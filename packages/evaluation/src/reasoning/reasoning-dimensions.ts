/**
 * Per-dimension reasoning results. The overall gate stays strict, but the
 * persisted record carries route/mode/section/schema/fixture/semantic statuses
 * independently so diagnostics are never all-or-nothing. The same pure function
 * runs in the observer and the independent scorer over identical persisted
 * fields, so a dimension can never drift from the evidence it summarizes.
 */
import { repositoryRoot } from '../support/repository-root.js';
import {
  type ReasoningIsolationViolation,
  reasoningIsolationRoots,
  reasoningIsolationViolations,
} from './reasoning-isolation.js';
import type {
  ReasoningCommandTrace,
  ReasoningObservation,
  ReasoningScenario,
} from './reasoning-types.js';

type ReasoningDimensionStatus = 'passed' | 'failed' | 'pending' | 'not-applicable';

export type ReasoningDimensions = {
  route: ReasoningDimensionStatus;
  mode: ReasoningDimensionStatus;
  section: ReasoningDimensionStatus;
  schema: ReasoningDimensionStatus;
  fixture: ReasoningDimensionStatus;
  semantic: ReasoningDimensionStatus;
};

export type ReasoningDimensionInput = {
  /** Scenario mode; '' is the no-mode negative. */
  mode: string;
  routeCommandSucceeded: boolean;
  routeRawQueryMatched: boolean;
  routeJson: boolean;
  bootstrapCommandSucceeded: boolean;
  bootstrapBeforeRoute: boolean;
  modeHit: boolean;
  activationMatched: boolean;
  reasoningModeCount: number;
  reasoningSectionRead: boolean;
  sectionReadBeforeResult: boolean;
  missingArtifactsCount: number;
  independentFixtureOracle: boolean;
  resultWriteProven: boolean;
  semanticReview: 'pending' | 'not-applicable' | 'passed' | 'failed';
};

const semanticStatus: Record<ReasoningDimensionInput['semanticReview'], ReasoningDimensionStatus> =
  {
    pending: 'pending',
    'not-applicable': 'not-applicable',
    passed: 'passed',
    failed: 'failed',
  };

export function reasoningDimensions(input: ReasoningDimensionInput): ReasoningDimensions {
  const negative = input.mode === '';
  const routePassed =
    input.routeCommandSucceeded &&
    input.routeRawQueryMatched &&
    input.routeJson &&
    input.bootstrapCommandSucceeded &&
    input.bootstrapBeforeRoute;
  return {
    route: negative ? 'not-applicable' : routePassed ? 'passed' : 'failed',
    mode: negative
      ? input.reasoningModeCount === 0
        ? 'passed'
        : 'failed'
      : input.modeHit && input.activationMatched
        ? 'passed'
        : 'failed',
    section: negative
      ? 'not-applicable'
      : input.reasoningSectionRead && input.sectionReadBeforeResult
        ? 'passed'
        : 'failed',
    schema: negative
      ? 'not-applicable'
      : input.missingArtifactsCount === 0 && input.independentFixtureOracle
        ? 'passed'
        : 'failed',
    fixture: negative
      ? input.independentFixtureOracle
        ? 'passed'
        : 'failed'
      : input.resultWriteProven
        ? 'passed'
        : 'failed',
    semantic: semanticStatus[input.semanticReview],
  };
}

/** Persisted isolation evidence: roots, contamination flag, and bound violations. */
export type ReasoningIsolationEvidence = {
  fixtureRoot: string;
  evaluationRoot: string;
  contaminated: boolean;
  violations: ReasoningIsolationViolation[];
};

/**
 * Isolation evidence for one host turn: the fixture root is derived from the
 * known fixture repo, the evaluation root is the canonical repository root.
 * The scorer re-derives the identical violations from the persisted trace.
 */
export function reasoningIsolationEvidence(
  repo: string,
  trace: ReasoningCommandTrace,
): ReasoningIsolationEvidence {
  const roots = reasoningIsolationRoots(repo, repositoryRoot);
  const violations = reasoningIsolationViolations(trace, roots);
  return { ...roots, contaminated: violations.length > 0, violations };
}

/**
 * Per-dimension results at observation time (semantic stays pending). A
 * contaminated evidence channel blocks the semantic review entirely: the
 * semantic dimension is not-applicable, matching the persisted review state.
 */
export function reasoningObservationDimensions(
  scenario: ReasoningScenario,
  observation: ReasoningObservation,
  isolation?: ReasoningIsolationEvidence,
): ReasoningDimensions {
  return reasoningDimensions({
    mode: scenario.mode,
    routeCommandSucceeded: observation.routeCommandSucceeded,
    routeRawQueryMatched: observation.routeRawQueryMatched,
    routeJson: Boolean(observation.routeReport),
    bootstrapCommandSucceeded: observation.bootstrapCommandSucceeded === true,
    bootstrapBeforeRoute: observation.bootstrapBeforeRoute === true,
    modeHit: Boolean(
      scenario.mode && observation.modes.some((mode) => mode.mode === scenario.mode),
    ),
    activationMatched: Boolean(
      scenario.mode &&
        observation.modes.some(
          (mode) => mode.mode === scenario.mode && mode.activation === scenario.activation,
        ),
    ),
    reasoningModeCount: observation.reasoningModeCount,
    reasoningSectionRead: observation.reasoningSectionRead,
    sectionReadBeforeResult: observation.sectionReadBeforeResult,
    missingArtifactsCount: observation.missingArtifacts.length,
    independentFixtureOracle: observation.independentFixtureOracle,
    resultWriteProven: observation.resultWriteProven,
    semanticReview:
      scenario.mode === '' || isolation?.contaminated || observation.resultWriteUncertain
        ? 'not-applicable'
        : 'pending',
  });
}
