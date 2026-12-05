/**
 * Typed surface of the host-neutral reasoning result-write contract (barrel).
 * The historical import path stays valid; the responsibility split lives in
 * `reasoning-result-write-structural`, `reasoning-observation-envelope`, and
 * `reasoning-result-write-observation`.
 */
export {
  isReasoningResultWrite,
  isUnrecognizedResultMutation,
} from './reasoning-result-write-structural.mjs';
export {
  hasUnknownResultMutation,
  isUnknownResultMutation,
} from './reasoning-result-mutation-class.mjs';
export {
  isResultWriteObservationEnvelope,
  isResultWriteRecordList,
  strictResultWriteEvalInvocation,
  strictResultWriteEvalInvocations,
  WRAPPABLE_EVAL_FLAGS,
} from './reasoning-observation-envelope.mjs';
export type {
  ResultWriteJournalAttestation,
  ResultWriteObservationEnvelope,
  ResultWriteRecord,
  ResultWriteSnapshot,
  ResultWriteToolWriteAttestation,
  ResultWriteWrapperAttestation,
} from './reasoning-observation-envelope.mjs';
export {
  provenResultWriteIndex,
  reasoningResultWriteUncertain,
  reasoningToolWriteCandidate,
} from './reasoning-result-write-observation.mjs';

/** The before/after artifact transition observed around one inline-eval command. */
export interface ResultWriteObservation {
  before: import('./reasoning-observation-envelope.mjs').ResultWriteSnapshot;
  after: import('./reasoning-observation-envelope.mjs').ResultWriteSnapshot;
}
