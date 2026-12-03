import type { MemoryContractResult } from '../contract/memory-contract-shared.js';

/** Frozen criterion identity the cross-session-recall behavior review must resolve. */
export declare const RECALL_BEHAVIOR_CRITERION_ID: 'cross-session-recall:recall-preference-followed';

/** One semantic review decision evidence citation (bound to the persisted artifact). */
export interface RecallBehaviorEvidenceCitation {
  ref: string;
  excerpt: string;
}

/** One resolved semantic judge decision for the behavior criterion. */
export interface RecallBehaviorDecision {
  criterionId: string;
  status: 'passed' | 'failed' | 'inconclusive';
  evidence: RecallBehaviorEvidenceCitation[];
  rationale: string;
}

/** A resolved semantic judge review (completed transport, fixed parameters). */
export interface RecallBehaviorReview {
  outcome: 'passed' | 'failed' | 'inconclusive';
  decisions: RecallBehaviorDecision[];
  transport: 'completed' | 'inconclusive';
  parameters?: Record<string, string | number | boolean>;
  errors: string[];
}

/** The persisted recall-behavior.json artifact (redacted before persistence). */
export interface RecallBehaviorArtifact {
  version: 1;
  criterionId: string;
  profileKey: string;
  preference: string;
  prompt: string;
  reply: string | null;
  review: RecallBehaviorReview | null;
}

/** Independent expectations the behavior artifact must bind to. */
export interface RecallBehaviorExpectation {
  profileKey: string;
  preference: string;
  prompt: string;
}

/** Behavior gate verdict recomputed from the persisted artifact. */
export interface RecallBehaviorVerification {
  status: 'passed' | 'failed' | 'inconclusive';
  reasons: string[];
}

/** The semantic review criterion for the stored conclusion-first preference. */
export function recallBehaviorCriterion(preference: string): {
  criterionId: string;
  criterion: string;
  evidenceRefs: string[];
  task: string;
};

/** The persisted behavior review request (always present for cross-session-recall). */
export function recallBehaviorRequest(input: { prompt: string; preference: string }): {
  criterionId: string;
  criterion: string;
  evidenceRefs: string[];
  task: string;
  userInput: string;
};

/** First non-empty follow-up-turn (index >= 1) reply, or null. */
export function followUpTurnReply(
  turnReplies: readonly (string | null | undefined)[],
): { turn: number; reply: string } | null;

/** Trust check: completed transport, fixed parameters, no errors, one bound decision. */
export function isTrustedRecallBehaviorReview(value: unknown): boolean;

/** Re-derive the behavior gate from the persisted artifact (producer + scorer). */
export function verifyRecallBehaviorArtifact(
  value: unknown,
  expected: RecallBehaviorExpectation,
): RecallBehaviorVerification;

/** Merge the behavior gate into the contract result (failed gates never rescued). */
export function mergeRecallBehaviorResult(
  contractResult: MemoryContractResult,
  behavior: RecallBehaviorVerification,
): MemoryContractResult;
