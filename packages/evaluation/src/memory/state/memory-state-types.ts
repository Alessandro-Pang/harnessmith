/** Typed-writer decision and file-state contract types for the Memory state verifier.
 * Shared by the transition classification helpers and the verifier itself so the
 * public import path (memory-state-verifier) can re-export them unchanged.
 */
export type ExpectedMemoryDecision = 'write' | 'no-write' | 'proposed' | 'blocked';
export type MemoryWriterAction =
  | 'created'
  | 'updated'
  | 'unchanged'
  | 'no-change'
  | 'proposed'
  | 'blocked';
export type MemoryStateTransition = 'created' | 'updated' | 'unchanged' | 'no-change' | 'blocked';
export type MemoryFailureCategory =
  | 'policy-mismatch'
  | 'state-mismatch'
  | 'evidence-missing'
  | 'verifier-failed'
  | 'infra-inconclusive'
  | 'qualitative-only'
  | 'evaluator-inconclusive';
export type MemoryVerificationOutcome = 'passed' | 'failed' | 'inconclusive';

/** A path-to-content-digest map captured independently before or after a trial. */
export interface MemoryFileState {
  files: Readonly<Record<string, string>>;
}

interface MemoryWriterEvent {
  action: MemoryWriterAction;
  /** Stable machine-readable reason; `reason` is accepted for adapters that expose that name. */
  reasonCode?: string;
  reason?: string;
}

export interface MemoryVerificationInput {
  before: MemoryFileState;
  after: MemoryFileState;
  expectedDecision: ExpectedMemoryDecision;
  expectedAction?: MemoryWriterAction;
  actual: MemoryWriterEvent;
  /** State/verifier evidence is incomplete when this is explicitly false. */
  evidence?: { complete?: boolean };
  /** An external verifier can report a failure independently of the writer. */
  verifier?: { status?: 'passed' | 'failed' | 'inconclusive'; message?: string };
  /** Trials with only qualitative transcript evidence cannot establish persistence. */
  qualitativeOnly?: boolean;
  /** Infrastructure could not produce a trustworthy state observation. */
  infrastructureInconclusive?: boolean;
  /** Independent semantic state oracle for free-form persisted meaning. */
  semantic?: { status: 'passed' | 'failed' | 'inconclusive'; message?: string };
}

export interface MemoryVerificationResult {
  transition: MemoryStateTransition;
  outcome: MemoryVerificationOutcome;
  failureCategory: MemoryFailureCategory | null;
  actualDecision: 'write' | 'no-write' | 'proposed' | 'blocked';
  reasons: string[];
  stateChanged: boolean;
}
