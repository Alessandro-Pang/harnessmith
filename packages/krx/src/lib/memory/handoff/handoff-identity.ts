import { createHash } from 'node:crypto';
import {
  isPortableIdentityComponent,
  maximumPortableIdentityCharacters,
} from '../../contract/portable-path-component.js';

/**
 * Pure handoff generation identity (schema 2). The session id is derived from
 * the stable workstream base plus generation; it never depends on a rowid or a
 * filesystem path. Legacy frontmatter identity readers are intentionally absent.
 */
export interface HandoffIdentity {
  sessionBase: string;
  generation: number;
  sessionId: string;
}

export function assertHandoffSessionId(session: string): void {
  if (!isPortableIdentityComponent(session, { minimumCharacters: 3 }) || session.endsWith('.md')) {
    throw new Error(`Invalid portable session id: ${session}`);
  }
}

function assertHandoffGeneration(generation: number): void {
  if (!Number.isSafeInteger(generation) || generation < 1) {
    throw new Error(`Invalid handoff generation: ${String(generation)}`);
  }
}

export function generatedHandoffSessionId(sessionBase: string, generation: number): string {
  assertHandoffSessionId(sessionBase);
  assertHandoffGeneration(generation);
  if (generation === 1) return sessionBase;
  const suffix = `--g${generation}`;
  if (sessionBase.length + suffix.length <= maximumPortableIdentityCharacters) {
    return `${sessionBase}${suffix}`;
  }
  const digest = createHash('sha256').update(sessionBase).digest('hex').slice(0, 16);
  const marker = `--${digest}${suffix}`;
  const prefixLength = maximumPortableIdentityCharacters - marker.length;
  if (prefixLength < 1) throw new Error(`Handoff generation is too large: ${generation}`);
  return `${sessionBase.slice(0, prefixLength)}${marker}`;
}
