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
import { reasoningResultWriteUncertain } from '../../../reasoning/reasoning-result-write.mjs';
import { nestedRoutePreserveNeedle } from '../../../reasoning/reasoning-route-evidence.js';
import { reasoningSectionEvidence } from '../../../reasoning/reasoning-scenarios.js';
import type {
  ReasoningCommandTrace,
  ReasoningObservation,
  ReasoningResult,
  ReasoningScenario,
} from '../../../reasoning/reasoning-types.js';
import {
  collectResultWriteObservation,
  type ResultWriteObservationChannel,
} from '../../../reasoning/reasoning-write-observation.js';
import type { HostProcessCapture } from '../../../runner/host-process.js';
import { evaluateCodexTurnCompletion } from '../codex-completion.js';
import { parseCodexReasoningCommand } from './reasoning-commands.mjs';
import {
  codexBootstrapIndex,
  codexResultWriteIndex,
  codexSectionReadIndex,
  recomputeCodexRouteEvidence,
} from './reasoning-recompute.js';
import { codexReasoningCanonicalDocPath } from './reasoning-setup.js';
import { boundTraceOutput, commandEvents } from './reasoning-trace.js';
import {
  codexContaminationError,
  codexReasoningEvidence,
  codexReasoningOutcome,
} from './reasoning-verdict.js';

// The recomputation contract is shared with the independent scorer; the
// historical export paths stay valid for existing consumers.
export { recomputeCodexRouteEvidence } from './reasoning-recompute.js';

function observeTurn(
  scenario: ReasoningScenario,
  repo: string,
  started: HostProcessCapture,
  resultArtifact: Record<string, unknown>,
  observationChannel?: ResultWriteObservationChannel,
  invalidFields: ReadonlySet<string> = new Set(),
): ReasoningObservation {
  const stdout = 'stdout' in started ? (started.stdout ?? '') : '';
  const events = commandEvents(stdout);
  // The persisted trace is the single structural source of truth: route,
  // section, and result identification all run on exactly the bounded bytes
  // the independent scorer recomputes from, never on the raw host output.
  const sectionEvidence = scenario.mode ? reasoningSectionEvidence[scenario.mode] : undefined;
  // Keep the section heading/marker inside the bounded bytes so the observer
  // and the scorer judge exactly the same persisted evidence. A verified
  // bootstrap's nested route object is preserved the same way, so the scorer
  // extracts the identical report from the persisted bytes. Result-write
  // side effects never come from command output: they come exclusively from
  // the parent-controlled observation envelope collected below.
  const preserve = sectionEvidence ? [sectionEvidence.heading, sectionEvidence.marker] : [];
  for (const event of events) {
    if (parseCodexReasoningCommand(event.command)?.subcommand !== 'bootstrap') continue;
    const needle = nestedRoutePreserveNeedle(event.output);
    if (needle) preserve.push(needle);
  }
  const commandTrace: ReasoningCommandTrace = events.map(({ command, exitCode, output, cwd }) => ({
    command: boundTraceOutput(command).slice(0, 2048),
    exitCode,
    output: boundTraceOutput(output, preserve),
    ...(cwd === undefined ? {} : { cwd }),
  }));
  const resultWriteObservation = observationChannel
    ? collectResultWriteObservation(observationChannel, commandTrace)
    : null;
  const routeEvidence = recomputeCodexRouteEvidence(commandTrace, scenario.prompt, repo);
  const { routeIndex, routeReport, modes, routeRawQueryMatched, routeCommandSucceeded } =
    routeEvidence;
  const bootstrapIndex = codexBootstrapIndex(commandTrace, repo);
  const bootstrapBeforeRoute =
    bootstrapIndex >= 0 && routeIndex >= 0 && bootstrapIndex <= routeIndex;
  const sectionIndex = codexSectionReadIndex(
    commandTrace,
    scenario.mode,
    codexReasoningCanonicalDocPath(repo),
  );
  const observedArtifacts = Object.keys(resultArtifact);
  const missingArtifacts = scenario.requiredArtifacts.filter((key) => {
    // A wrong-type required field is not a usable artifact: count it missing.
    if (invalidFields.has(key)) return true;
    const value = resultArtifact[key];
    return (
      value === undefined ||
      value === null ||
      value === '' ||
      (Array.isArray(value) && value.length === 0)
    );
  });
  const { fixtureOracle, independentFixtureOracle } = observeReasoningFixtureOracle(
    scenario,
    repo,
    resultArtifact,
    commandTrace,
  );
  const resultIndex = codexResultWriteIndex(commandTrace, resultWriteObservation);
  const sectionReadBeforeResult =
    sectionIndex >= 0 && routeIndex >= 0 && resultIndex > sectionIndex && sectionIndex > routeIndex;
  return {
    started,
    commandTrace,
    ...(routeReport === undefined ? {} : { routeReport }),
    modes,
    routeIndex,
    sectionIndex,
    resultIndex,
    bootstrapIndex,
    bootstrapCommandSucceeded: bootstrapIndex >= 0,
    bootstrapBeforeRoute,
    routeRawQueryMatched,
    routeCommandSucceeded,
    reasoningSectionRead: sectionIndex >= 0,
    sectionReadBeforeResult,
    resultArtifact,
    ...(fixtureOracle ? { fixtureOracle } : {}),
    observedArtifacts,
    missingArtifacts,
    independentFixtureOracle,
    reasoningModeCount: modes.length,
    resultWriteProven: resultIndex >= 0,
    resultWriteUncertain: reasoningResultWriteUncertain(commandTrace, resultWriteObservation),
    resultWriteObservation,
  };
}

export function buildReasoningResult(
  scenario: ReasoningScenario,
  repo: string,
  started: HostProcessCapture,
  observationChannel?: ResultWriteObservationChannel,
): ReasoningResult {
  if (started.kind === 'evaluator-failure') {
    return reasoningEvaluatorFailure(scenario, `reasoning-host-capture:${started.reason}`);
  }
  if (started.kind === 'completed') {
    const completion = evaluateCodexTurnCompletion({
      status: started.exitCode,
      signal: null,
      error: null,
      stdout: started.stdout,
      stderr: started.stderr,
    });
    if (!completion.completed) {
      return reasoningEvaluatorFailure(
        scenario,
        `incomplete-codex-turn:${completion.reasons.join(';')}`,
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
    return reasoningEvaluatorFailure(scenario, `invalid-reasoning-result:${read.error}`);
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
      observationChannel,
      invalidFields,
    );
  } catch (error) {
    return reasoningEvaluatorFailure(scenario, `reasoning-observation-failed:${String(error)}`);
  }
  const activation = scenario.mode
    ? observation.modes.find((mode) => mode.mode === scenario.mode)
    : undefined;
  const hostCompleted = started.kind === 'completed';
  const isolation = reasoningIsolationEvidence(repo, observation.commandTrace);
  const dimensions = reasoningObservationDimensions(scenario, observation, isolation);
  const outcome = codexReasoningOutcome(
    scenario,
    observation,
    activation,
    hostCompleted,
    isolation,
  );
  const hostError = hostCompleted
    ? undefined
    : `${started.kind}:${'reason' in started ? started.reason : 'unknown'}`;
  const error = [hostError, codexContaminationError(isolation), reasoningArtifactError(read)]
    .filter(Boolean)
    .join('; ');
  return {
    id: scenario.id,
    outcome,
    evidence: codexReasoningEvidence(
      scenario,
      observation,
      activation,
      hostCompleted,
      isolation,
      dimensions,
    ),
    ...(error ? { error } : {}),
  };
}
