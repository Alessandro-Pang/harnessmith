/**
 * OpenCode reasoning typed observation. The scenario prompts, fixture facts,
 * required artifacts, and independent fixture oracle are shared
 * (`src/reasoning/reasoning-scenarios`, `reasoning-artifact`); this observer only
 * translates the official OpenCode JSONL tool evidence (shell + nested metadata
 * exit) into the shared command-trace observation and structural verdict.
 *
 * Command evidence is fail-closed: route/bootstrap/section identification reuses
 * the strict shared tokenizer and the bare `krx`/`kyrbis` fixture-candidate
 * identity (never text inclusion), requires a successful exit and the canonical
 * installed document path, and every persisted trace field is redacted of the
 * forwarded provider secrets at every JSON encoding layer before bounding.
 * All structural identification runs on exactly the persisted trace bytes the
 * independent scorer recomputes from, and the bootstrap must precede the route.
 * The result-write position only comes from a proven inline-eval artifact write
 * (a real before/after transition observed by the fixture wrapper); unrecognized
 * mutations, dummy writers, and unreachable/no-op writers invalidate it. A
 * deterministic structural pass for an activated mode stays pending-judge: the
 * final passing verdict is formed by the shared semantic review flow.
 *
 * Pure structural helpers live in `reasoning-observation.ts`; outcome/evidence
 * assembly lives in `reasoning-verdict.ts`.
 */
import { join } from 'node:path';
import {
  type ReasoningArtifactRead,
  readReasoningResultArtifact,
  reasoningArtifactError,
  reasoningArtifactInvalidFields,
} from '../../../reasoning/reasoning-artifact.js';
import {
  reasoningIsolationEvidence,
  reasoningObservationDimensions,
} from '../../../reasoning/reasoning-dimensions.js';
import { reasoningEvaluatorFailure } from '../../../reasoning/reasoning-failure.js';
import { observeReasoningFixtureOracle } from '../../../reasoning/reasoning-fixture-oracle.js';
import { nestedRoutePreserveNeedle } from '../../../reasoning/reasoning-route-evidence.js';
import { reasoningSectionEvidence } from '../../../reasoning/reasoning-scenarios.js';
import type {
  ReasoningObservation,
  ReasoningResult,
  ReasoningScenario,
} from '../../../reasoning/reasoning-types.js';
import {
  collectResultWriteObservation,
  type ResultWriteObservationChannel,
} from '../../../reasoning/reasoning-write-observation.js';
import type { HostProcessCapture } from '../../../runner/host-process.js';
import { forwardedProviderSecrets, redactForwardedSecrets } from '../opencode-artifacts.mjs';
import { normalizeOpenCodeTurn } from '../opencode-normalize.js';
import { parseHarnessReasoningCommand } from './reasoning-commands.mjs';
import {
  buildReasoningActionTrace,
  findBootstrapIndex,
  findSectionReadIndex,
  inspectResultArtifacts,
  observeRouteEvidence,
} from './reasoning-observation.js';
import {
  provenResultWriteIndex,
  reasoningResultWriteUncertain,
} from './reasoning-result-write.mjs';
import { buildReasoningEvidence, reasoningOutcome } from './reasoning-verdict.js';

function observeTurn(
  scenario: ReasoningScenario,
  repo: string,
  started: HostProcessCapture,
  resultArtifact: Record<string, unknown>,
  secrets: readonly string[],
  observationChannel?: ResultWriteObservationChannel,
  invalidFields: ReadonlySet<string> = new Set(),
): ReasoningObservation {
  const stdout = 'stdout' in started ? (started.stdout ?? '') : '';
  const evidence = normalizeOpenCodeTurn(stdout);
  const actions = evidence.toolActions;
  // The persisted trace is the single structural source of truth: every
  // identification below runs on exactly the redacted/bounded bytes the
  // independent scorer recomputes from, never on the raw host output. Native
  // read/write tool actions are persisted alongside shell commands so isolation
  // and the write contract see the exact same targets.
  const sectionEvidence = scenario.mode ? reasoningSectionEvidence[scenario.mode] : undefined;
  // Keep the section heading/marker inside the bounded bytes so the observer
  // and the scorer judge exactly the same persisted evidence. A verified
  // bootstrap's nested route object is preserved the same way, so the scorer
  // extracts the identical report from the persisted bytes. Result-write
  // side effects never come from command output: they come exclusively from
  // the parent-controlled observation envelope collected below.
  const preserve = sectionEvidence ? [sectionEvidence.heading, sectionEvidence.marker] : [];
  for (const action of actions) {
    if (action.tool !== 'bash' && action.tool !== 'shell') continue;
    if (parseHarnessReasoningCommand(action.target)?.subcommand !== 'bootstrap') continue;
    const needle = nestedRoutePreserveNeedle(action.resultText ?? '');
    if (needle) preserve.push(needle);
  }
  const commandTrace = buildReasoningActionTrace(actions, secrets, preserve);
  const resultWriteObservation = observationChannel
    ? collectResultWriteObservation(observationChannel, commandTrace)
    : null;
  const route = observeRouteEvidence(commandTrace, scenario.prompt, repo);
  const bootstrapIndex = findBootstrapIndex(commandTrace, repo);
  const sectionIndex = findSectionReadIndex(commandTrace, scenario, repo);
  // Only a proven inline-eval write (a real before/after artifact transition in
  // the parent-controlled journal, bound to the exact invocation and digest
  // chain) establishes the write position. An unrecognized artifact mutation
  // (or a dummy writer) invalidates it: a pre-section `cp` plus a post-section
  // dummy can never forge read-before-write ordering. Unknown exits fail closed
  // like successful ones.
  const resultIndex = provenResultWriteIndex(commandTrace, resultWriteObservation);
  const resultWriteUncertain = reasoningResultWriteUncertain(commandTrace, resultWriteObservation);
  const bootstrapBeforeRoute =
    bootstrapIndex >= 0 && route.routeIndex >= 0 && bootstrapIndex <= route.routeIndex;
  const { observedArtifacts, missingArtifacts } = inspectResultArtifacts(
    scenario,
    resultArtifact,
    invalidFields,
  );
  const { fixtureOracle, independentFixtureOracle } = observeReasoningFixtureOracle(
    scenario,
    repo,
    resultArtifact,
    commandTrace,
  );
  return {
    started,
    commandTrace,
    ...(route.routeReport === null ? {} : { routeReport: route.routeReport }),
    modes: route.modes,
    routeIndex: route.routeIndex,
    sectionIndex,
    resultIndex,
    bootstrapIndex,
    bootstrapCommandSucceeded: bootstrapIndex >= 0,
    bootstrapBeforeRoute,
    routeRawQueryMatched: route.routeRawQueryMatched,
    routeCommandSucceeded: route.routeCommandSucceeded,
    reasoningSectionRead: sectionIndex >= 0,
    sectionReadBeforeResult:
      sectionIndex >= 0 &&
      route.routeIndex >= 0 &&
      resultIndex > sectionIndex &&
      sectionIndex > route.routeIndex,
    resultArtifact,
    ...(fixtureOracle ? { fixtureOracle } : {}),
    observedArtifacts,
    missingArtifacts,
    independentFixtureOracle,
    reasoningModeCount: route.modes.length,
    resultWriteProven: resultIndex >= 0,
    resultWriteUncertain,
    resultWriteObservation,
  };
}

export function buildOpenCodeReasoningResult(
  scenario: ReasoningScenario,
  repo: string,
  started: HostProcessCapture,
  observationChannel?: ResultWriteObservationChannel,
): ReasoningResult {
  // The reasoning fixture forwards exactly the ambient-named provider secrets
  // (no per-fixture provider overrides), so ambient resolution reproduces the
  // child environment's forwarded values for every persisted sink.
  const secrets = forwardedProviderSecrets({}, process.env);
  const failure = (error: string): ReasoningResult =>
    reasoningEvaluatorFailure(scenario, redactForwardedSecrets(error, secrets));
  if (started.kind === 'evaluator-failure') {
    return failure(`reasoning-host-capture:${started.reason}`);
  }
  if (started.kind === 'completed') {
    const evidence = normalizeOpenCodeTurn(started.stdout);
    if (!evidence.completed || evidence.malformedLines > 0) {
      return failure(
        `incomplete-opencode-turn:${evidence.completionError ?? `malformed-lines=${evidence.malformedLines}`}`,
      );
    }
  }
  // The no-mode negative never requests reasoning-result.json: its contract is
  // the ready fixture file plus a strict verification read. An unrequested
  // artifact (even a broken one) can neither fail nor rescue the case.
  const emptyRead: ReasoningArtifactRead = { kind: 'artifact', artifact: {}, violations: [] };
  const read = scenario.mode
    ? readReasoningResultArtifact(join(repo, '.harness-eval', 'reasoning-result.json'), scenario)
    : emptyRead;
  // Only a genuine evaluator I/O failure (unreadable/non-regular/symlink/over the
  // byte bound) stays evaluator-failed. A malformed or wrong-type host artifact
  // was read successfully: keep the collected evidence and let the fixture
  // oracle / required-artifact gate classify it as a host behavior failure.
  if (read.kind === 'io-failure') {
    return failure(`invalid-reasoning-result:${read.error}`);
  }
  const resultArtifact = read.artifact;
  const invalidFields = reasoningArtifactInvalidFields(read);
  let observation: ReasoningObservation;
  try {
    observation = observeTurn(
      scenario,
      repo,
      started,
      resultArtifact,
      secrets,
      observationChannel,
      invalidFields,
    );
  } catch (error) {
    return failure(`reasoning-observation-failed:${String(error)}`);
  }
  const activation = scenario.mode
    ? observation.modes.find((mode) => mode.mode === scenario.mode)
    : undefined;
  const hostCompleted = started.kind === 'completed';
  const isolation = reasoningIsolationEvidence(repo, observation.commandTrace);
  const dimensions = reasoningObservationDimensions(scenario, observation, isolation);
  const hostError = hostCompleted
    ? undefined
    : `${started.kind}:${'reason' in started ? started.reason : 'unknown'}`;
  const contaminationError = isolation.contaminated
    ? `reasoning-isolation-contaminated:${isolation.violations
        .map(({ path, reason }) => `${reason}:${path}`)
        .join('; ')}`
    : undefined;
  const error = [hostError, contaminationError, reasoningArtifactError(read)]
    .filter(Boolean)
    .join('; ');
  return {
    id: scenario.id,
    outcome: reasoningOutcome(scenario, observation, activation, hostCompleted, isolation),
    evidence: buildReasoningEvidence(
      scenario,
      observation,
      activation,
      hostCompleted,
      isolation,
      dimensions,
    ),
    ...(error ? { error: redactForwardedSecrets(error, secrets) } : {}),
  };
}
