/**
 * Typed surface of the OpenCode reasoning result-write contract for adapter
 * TypeScript. The host-neutral judgment lives in `src/reasoning`; these are the
 * historical export paths shared verbatim with the other Host adapters.
 */
export type { ResultWriteObservationEnvelope } from '../../../reasoning/reasoning-result-write.mjs';
export {
  isReasoningResultWrite,
  isUnrecognizedResultMutation,
  provenResultWriteIndex,
  reasoningResultWriteUncertain,
} from '../../../reasoning/reasoning-result-write.mjs';
