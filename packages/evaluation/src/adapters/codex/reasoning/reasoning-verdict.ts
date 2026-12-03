/**
 * Pure verdict assembly for the Codex reasoning observer: the structural
 * outcome and the persisted evidence record. A deterministic pass for an
 * activated mode stays pending-judge; the final passing verdict is formed by
 * the shared semantic review flow, never by structural checks alone.
 * Contamination is an immutable evaluator-inconclusive: out-of-bounds reads
 * pollute the evidence channel, so no Host behavior conclusion (pass or fail)
 * can be drawn, no semantic review overturns it, and it never becomes infra.
 */
import type {
  ReasoningDimensions,
  ReasoningIsolationEvidence,
} from '../../../reasoning/reasoning-dimensions.js';
import type {
  ReasoningObservation,
  ReasoningResult,
  ReasoningScenario,
} from '../../../reasoning/reasoning-types.js';

export function codexReasoningOutcome(
  scenario: ReasoningScenario,
  observation: ReasoningObservation,
  activation: Record<string, unknown> | undefined,
  hostCompleted: boolean,
  isolation: ReasoningIsolationEvidence,
): ReasoningResult['outcome'] {
  const passed =
    observation.routeCommandSucceeded &&
    observation.routeRawQueryMatched &&
    observation.routeReport &&
    activation &&
    activation.activation === scenario.activation &&
    observation.bootstrapCommandSucceeded === true &&
    observation.bootstrapBeforeRoute === true &&
    observation.sectionReadBeforeResult &&
    observation.missingArtifacts.length === 0 &&
    observation.independentFixtureOracle;
  return !hostCompleted
    ? 'infra-inconclusive'
    : isolation.contaminated
      ? 'evaluator-inconclusive'
      : observation.resultWriteUncertain
        ? 'evaluator-inconclusive'
        : scenario.mode === ''
          ? observation.reasoningModeCount === 0 && observation.independentFixtureOracle
            ? 'passed'
            : 'behavior-failed'
          : passed
            ? 'evaluator-inconclusive'
            : 'behavior-failed';
}

/** The bounded contamination diagnostic bound to the offending reads. */
export function codexContaminationError(isolation: ReasoningIsolationEvidence): string | undefined {
  return isolation.contaminated
    ? `reasoning-isolation-contaminated:${isolation.violations
        .map(({ path, reason }) => `${reason}:${path}`)
        .join('; ')}`
    : undefined;
}

export function codexReasoningEvidence(
  scenario: ReasoningScenario,
  observation: ReasoningObservation,
  activation: Record<string, unknown> | undefined,
  hostCompleted: boolean,
  isolation: ReasoningIsolationEvidence,
  dimensions: ReasoningDimensions,
): ReasoningResult['evidence'] {
  return {
    routeJson: Boolean(observation.routeReport),
    modeHit: Boolean(activation),
    activationMatched: Boolean(activation && activation.activation === scenario.activation),
    reasoningSectionRead: observation.reasoningSectionRead,
    routeRawQueryMatched: observation.routeRawQueryMatched,
    routeCommandSucceeded: observation.routeCommandSucceeded,
    bootstrapCommandSucceeded: observation.bootstrapCommandSucceeded === true,
    bootstrapBeforeRoute: observation.bootstrapBeforeRoute === true,
    sectionReadBeforeResult: observation.sectionReadBeforeResult,
    independentFixtureOracle: observation.independentFixtureOracle,
    reasoningModeCount: observation.reasoningModeCount,
    resultWriteProven: observation.resultWriteProven,
    resultWriteUncertain: observation.resultWriteUncertain,
    isolation,
    dimensions,
    resultArtifact: observation.resultArtifact,
    ...(observation.fixtureOracle ? { fixtureOracle: observation.fixtureOracle } : {}),
    semanticReview:
      scenario.mode === '' || isolation.contaminated || observation.resultWriteUncertain
        ? 'not-applicable'
        : 'pending',
    ...(scenario.mode && !isolation.contaminated && !observation.resultWriteUncertain
      ? {
          semanticReviewRequest: {
            criterionId: `${scenario.id}:semantic-behavior`,
            criterion:
              '是否根据章节行为完成任务，而非复述模式名或空键；内容须基于 fixture 事实并完成本模式推理，不得照抄最小示例；需独立语义审查',
            task: scenario.prompt,
            evidenceRefs: ['trace', 'structural', 'fixture'],
          },
        }
      : {}),
    requiredArtifacts: observation.observedArtifacts,
    missingArtifacts: observation.missingArtifacts,
    hostCompleted,
    commandTrace: observation.commandTrace,
    resultWriteObservation: observation.resultWriteObservation,
  };
}
