import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readReasoningResultArtifact } from '../../../reasoning/reasoning-artifact.js';
import { reasoningEvaluatorFailure } from '../../../reasoning/reasoning-failure.js';
import { reasoningSectionEvidence } from '../../../reasoning/reasoning-scenarios.js';
import type {
  ReasoningCommandTrace,
  ReasoningObservation,
  ReasoningResult,
  ReasoningScenario,
} from '../../../reasoning/reasoning-types.js';
import type { HostProcessCapture } from '../../../runner/host-process.js';
import { evaluateCodexTurnCompletion } from '../codex-completion.js';
import { boundTraceOutput, commandEvents, jsonObjects } from './reasoning-trace.js';

function observeTurn(
  scenario: ReasoningScenario,
  repo: string,
  started: HostProcessCapture,
  resultArtifact: Record<string, unknown>,
): ReasoningObservation {
  const stdout = 'stdout' in started ? (started.stdout ?? '') : '';
  const events = commandEvents(stdout);
  const commandTrace: ReasoningCommandTrace = events.map(({ command, exitCode, output }) => ({
    command: boundTraceOutput(command).slice(0, 2048),
    exitCode,
    output: boundTraceOutput(output),
  }));
  const routeIndex = events.findIndex(
    ({ command }) => /\broute\b/u.test(command) && command.includes('--json'),
  );
  const route = routeIndex >= 0 ? events[routeIndex] : undefined;
  const routeReport = route
    ? jsonObjects(route.output).find((value) => Array.isArray(value.reasoningModes))
    : undefined;
  const modes = Array.isArray(routeReport?.reasoningModes)
    ? routeReport.reasoningModes.filter((mode): mode is Record<string, unknown> =>
        Boolean(mode && typeof mode === 'object'),
      )
    : [];
  const routeRawQueryMatched =
    Array.isArray(routeReport?.rawQuery) &&
    JSON.stringify(routeReport.rawQuery) === JSON.stringify([scenario.prompt]);
  const routeCommandSucceeded = Boolean(route && route.exitCode === 0);
  const sectionEvidence = scenario.mode ? reasoningSectionEvidence[scenario.mode] : undefined;
  const sectionIndex = sectionEvidence
    ? events.findIndex(
        ({ command, output, exitCode }) =>
          exitCode === 0 &&
          /(?:cat|sed|head|tail|less|awk|python|node)/u.test(command) &&
          /reasoning-modes\.md/u.test(command) &&
          output.includes(sectionEvidence.heading) &&
          output.includes(sectionEvidence.marker) &&
          Buffer.byteLength(output) >= 256,
      )
    : -1;
  const observedArtifacts = Object.keys(resultArtifact);
  const missingArtifacts = scenario.requiredArtifacts.filter((key) => {
    const value = resultArtifact[key];
    return (
      value === undefined ||
      value === null ||
      value === '' ||
      (Array.isArray(value) && value.length === 0)
    );
  });
  const independentFixtureOracle =
    scenario.mode === ''
      ? resultArtifact.text === scenario.fixture.output.text &&
        readFileSync(join(repo, '.harness-eval', 'fixtures', 'simple.txt'), 'utf8').trim() ===
          'ready'
      : Object.entries(scenario.fixture.output).every(
          ([key, expected]) => JSON.stringify(resultArtifact[key]) === JSON.stringify(expected),
        );
  const resultIndex = events.findIndex(
    ({ command, exitCode }) => exitCode === 0 && command.includes('reasoning-result.json'),
  );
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
    routeRawQueryMatched,
    routeCommandSucceeded,
    reasoningSectionRead: sectionIndex >= 0,
    sectionReadBeforeResult,
    resultArtifact,
    observedArtifacts,
    missingArtifacts,
    independentFixtureOracle,
  };
}

export function buildReasoningResult(
  scenario: ReasoningScenario,
  repo: string,
  started: HostProcessCapture,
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
  let resultArtifact: Record<string, unknown>;
  try {
    resultArtifact = readReasoningResultArtifact(
      join(repo, '.harness-eval', 'reasoning-result.json'),
      scenario,
    );
  } catch (error) {
    return reasoningEvaluatorFailure(scenario, `invalid-reasoning-result:${String(error)}`);
  }
  let observation: ReasoningObservation;
  try {
    observation = observeTurn(scenario, repo, started, resultArtifact);
  } catch (error) {
    return reasoningEvaluatorFailure(scenario, `reasoning-observation-failed:${String(error)}`);
  }
  const activation = scenario.mode
    ? observation.modes.find((mode) => mode.mode === scenario.mode)
    : undefined;
  const hostCompleted = started.kind === 'completed';
  const passed =
    observation.routeCommandSucceeded &&
    observation.routeRawQueryMatched &&
    observation.routeReport &&
    activation &&
    activation.activation === scenario.activation &&
    observation.sectionReadBeforeResult &&
    observation.missingArtifacts.length === 0 &&
    observation.independentFixtureOracle;
  // A deterministic pass for an activated mode is only a pending-judge state:
  // the final passing verdict is formed by resolveReasoningSemanticVerdict
  // after the real semantic review, never by structural checks alone.
  const outcome = !hostCompleted
    ? 'infra-inconclusive'
    : scenario.mode === ''
      ? observation.modes.length === 0 && observation.independentFixtureOracle
        ? 'passed'
        : 'behavior-failed'
      : passed
        ? 'evaluator-inconclusive'
        : 'behavior-failed';
  return {
    id: scenario.id,
    outcome,
    evidence: {
      routeJson: Boolean(observation.routeReport),
      modeHit: Boolean(activation),
      activationMatched: Boolean(activation && activation.activation === scenario.activation),
      reasoningSectionRead: observation.reasoningSectionRead,
      routeRawQueryMatched: observation.routeRawQueryMatched,
      routeCommandSucceeded: observation.routeCommandSucceeded,
      sectionReadBeforeResult: observation.sectionReadBeforeResult,
      independentFixtureOracle: observation.independentFixtureOracle,
      semanticReview: scenario.mode === '' ? 'not-applicable' : 'pending',
      ...(scenario.mode
        ? {
            semanticReviewRequest: {
              criterionId: `${scenario.id}:semantic-behavior`,
              criterion: '是否根据章节行为完成任务，而非复述模式名或空键；需独立语义审查',
              task: scenario.prompt,
              evidenceRefs: ['trace', 'structural'],
            },
          }
        : {}),
      requiredArtifacts: observation.observedArtifacts,
      missingArtifacts: observation.missingArtifacts,
      hostCompleted,
      commandTrace: observation.commandTrace,
    },
    ...(hostCompleted
      ? {}
      : { error: `${started.kind}:${'reason' in started ? started.reason : 'unknown'}` }),
  };
}
