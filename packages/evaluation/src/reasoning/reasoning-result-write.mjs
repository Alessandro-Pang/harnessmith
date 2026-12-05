/**
 * Host-neutral reasoning result-write contract (barrel). The write position
 * used for read-before-write ordering must come from a strict inline-eval
 * script with a recognizable write call targeting the exact artifact path AND
 * a proven artifact side effect observed through the evaluator-controlled
 * channel — never from guest stdout. The responsibility split keeps every
 * historical import path valid:
 *
 * - `reasoning-result-write-structural.mjs`: the strict write/mutation form
 *   contract (candidates, dummy printers, unrecognized mutations, absolute-path
 *   bypass heads).
 * - `reasoning-observation-envelope.mjs`: the wrapper observation predicate and
 *   the persisted parent-observation envelope shape (records, snapshots,
 *   wrapper/journal attestations, bounded budget).
 * - `reasoning-result-write-observation.mjs`: the shared judgment binding the
 *   envelope to the persisted trace and the real artifact bytes; any divergence
 *   fails closed. Guest-printed marker/JSON footers are inert noise.
 *
 * Every Host observer and the independent scorer consume these exact exports,
 * so the structural judgment is identical on both sides.
 */

export {
  isResultWriteObservationEnvelope,
  isResultWriteRecordList,
  strictResultWriteEvalInvocation,
  strictResultWriteEvalInvocations,
  WRAPPABLE_EVAL_FLAGS,
} from './reasoning-observation-envelope.mjs';
export {
  hasUnknownResultMutation,
  isUnknownResultMutation,
} from './reasoning-result-mutation-class.mjs';
export {
  provenResultWriteIndex,
  reasoningResultWriteUncertain,
  reasoningToolWriteCandidate,
} from './reasoning-result-write-observation.mjs';
export {
  isReasoningResultWrite,
  isUnrecognizedResultMutation,
} from './reasoning-result-write-structural.mjs';
