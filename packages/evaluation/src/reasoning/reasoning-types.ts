import type { HostProcessCapture } from '../runner/host-process.js';
import type { ReasoningDimensions, ReasoningIsolationEvidence } from './reasoning-dimensions.js';
import type { ReasoningFixtureOracleEvidence } from './reasoning-fixture-oracle.js';
import type { ResultWriteObservationEnvelope } from './reasoning-result-write.mjs';

export type ReasoningScenario = {
  id: string;
  prompt: string;
  mode: string;
  activation: 'explicit' | 'inferred' | 'none';
  requiredArtifacts: string[];
  fixture: { facts: Record<string, unknown>; output: Record<string, unknown> };
};

export type ReasoningAttempt = { signal: AbortSignal; deadlineMs: number };

/**
 * A normalized native Host tool action (OpenCode read/glob/grep/list/write/edit/
 * patch) persisted verbatim alongside shell commands. `command` is empty for a
 * native entry; the exact `target` (and search-root `path` for glob/grep) is the
 * isolation evidence. `outcome` is the host-reported tool status, never a shell
 * exit code.
 */
export type ReasoningNativeAction = {
  tool: string;
  target: string;
  path?: string;
  outcome: 'completed' | 'failed' | 'pending';
  /**
   * Host-reported partial-read window for a native `read`, when present. A
   * section read requires a full-file read (both absent); any explicit window
   * fails closed because it may not cover the target section.
   */
  offset?: number;
  limit?: number;
};

export type ReasoningCommandTrace = Array<{
  command: string;
  exitCode: number | null;
  output: string;
  /**
   * Independent host-reported working directory for this invocation, when the
   * Host JSONL carries it. The only cwd proof accepted for `$(pwd)`
   * normalization; absent means fail closed.
   */
  cwd?: string;
  /** Present only for a normalized native tool action; `command` is then empty. */
  native?: ReasoningNativeAction;
}>;

export type ReasoningResult = {
  id: string;
  outcome:
    | 'passed'
    | 'behavior-failed'
    | 'infra-inconclusive'
    | 'evaluator-failed'
    | 'evaluator-inconclusive';
  evidence: {
    routeJson: boolean;
    modeHit: boolean;
    activationMatched: boolean;
    reasoningSectionRead: boolean;
    requiredArtifacts: string[];
    missingArtifacts: string[];
    hostCompleted: boolean;
    routeRawQueryMatched: boolean;
    routeCommandSucceeded: boolean;
    /** Host-specific bootstrap proof; adapters without a bootstrap contract omit it. */
    bootstrapCommandSucceeded?: boolean;
    /** Host-specific bootstrap-before-route ordering; adapters without a bootstrap contract omit it. */
    bootstrapBeforeRoute?: boolean;
    sectionReadBeforeResult: boolean;
    independentFixtureOracle: boolean;
    semanticReview: 'pending' | 'not-applicable' | 'passed' | 'failed';
    semanticReviewError?: string;
    commandTrace: ReasoningCommandTrace;
    /**
     * Number of reasoning modes in the accepted route report; the no-mode
     * negative requires zero. Recomputed from the persisted trace.
     */
    reasoningModeCount?: number;
    /** True only when the parent-controlled envelope proves the artifact write. */
    resultWriteProven?: boolean;
    /**
     * True when an unknown (unprovable) artifact mutation makes the write provenance
     * undeterminable: the case is evaluator-inconclusive, not a Host behavior failure.
     */
    resultWriteUncertain?: boolean;
    /** Host execution isolation: roots plus deterministic contamination evidence. */
    isolation?: ReasoningIsolationEvidence;
    /** Per-dimension results; the overall gate stays strict, diagnostics do not. */
    dimensions?: ReasoningDimensions;
    /** The parent-read result artifact; the scorer re-derives the schema oracle. */
    resultArtifact?: Record<string, unknown>;
    /**
     * Parent-read final simple.txt bytes/digest for the no-mode negative; the
     * scorer recomputes the fixture oracle from these bytes, never a boolean.
     */
    fixtureOracle?: ReasoningFixtureOracleEvidence;
    /**
     * Parent-controlled result-write observation envelope; null when no trusted
     * channel was available. Omitted only in the shared evaluator-failure shape.
     */
    resultWriteObservation?: ResultWriteObservationEnvelope | null;
    semanticReviewRequest?: {
      criterionId: string;
      criterion: string;
      task: string;
      evidenceRefs: string[];
    };
  };
  error?: string;
};

export type ReasoningObservation = {
  started: HostProcessCapture;
  commandTrace: ReasoningCommandTrace;
  routeReport?: Record<string, unknown>;
  modes: Array<Record<string, unknown>>;
  routeIndex: number;
  sectionIndex: number;
  resultIndex: number;
  /** Successful candidate bootstrap command position; -1 when absent. */
  bootstrapIndex?: number;
  bootstrapCommandSucceeded?: boolean;
  /** True only when a successful bootstrap precedes (or equals) the route position. */
  bootstrapBeforeRoute?: boolean;
  routeRawQueryMatched: boolean;
  routeCommandSucceeded: boolean;
  reasoningSectionRead: boolean;
  sectionReadBeforeResult: boolean;
  resultArtifact: Record<string, unknown>;
  /** Parent-read no-mode fixture snapshot; undefined for activated modes. */
  fixtureOracle?: ReasoningFixtureOracleEvidence;
  observedArtifacts: string[];
  missingArtifacts: string[];
  independentFixtureOracle: boolean;
  /** Number of modes in the accepted route report (zero for the negative). */
  reasoningModeCount: number;
  /** True only when the proven write position exists in the parent envelope. */
  resultWriteProven: boolean;
  /** True when an unknown artifact mutation makes write provenance undeterminable. */
  resultWriteUncertain: boolean;
  /** Parent-controlled observation envelope persisted verbatim into the evidence. */
  resultWriteObservation: ResultWriteObservationEnvelope | null;
};
