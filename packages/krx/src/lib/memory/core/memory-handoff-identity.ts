import {
  assertHandoffSessionId,
  generatedHandoffSessionId,
  type HandoffIdentity,
} from '../handoff/handoff-identity.js';

/**
 * Legacy frontmatter handoff identity reader, retained only for the file-based
 * work-state validation rules. The pure generation identity helpers live in the
 * schema 2 `handoff/handoff-identity.ts` owner and are re-exported here for the
 * existing rule consumers.
 */
export { assertHandoffSessionId, type HandoffIdentity };

export function handoffIdentityFromMetadata(metadata: Map<string, unknown>): HandoffIdentity {
  const sessionId = metadata.get('session-id');
  if (typeof sessionId !== 'string') throw new Error('Handoff session-id is missing');
  assertHandoffSessionId(sessionId);
  const storedBase = metadata.get('session-base');
  const storedGeneration = metadata.get('handoff-generation');
  if (typeof storedBase !== 'string' || typeof storedGeneration !== 'number') {
    throw new Error('Handoff generation identity is incomplete');
  }
  assertHandoffSessionId(storedBase);
  if (generatedHandoffSessionId(storedBase, storedGeneration) !== sessionId) {
    throw new Error('Handoff generation identity does not match session-id');
  }
  return { sessionBase: storedBase, generation: storedGeneration, sessionId };
}
