/**
 * Historical export path: the host-neutral result-write contract lives in
 * `src/reasoning/reasoning-result-write.mjs` so every Host observer and the
 * independent scorer share the exact same write/mutation judgment.
 */
export {
  isReasoningResultWrite,
  isUnrecognizedResultMutation,
  provenResultWriteIndex,
  reasoningResultWriteUncertain,
} from '../../../reasoning/reasoning-result-write.mjs';
