import {
  activateDocument,
  archiveDocument,
  closeDocument,
  type DocumentLifecycleResult,
  supersedeDocument,
} from '../../lib/memory/lifecycle/document-lifecycle.js';
import type { Io, Runtime } from '../../types.js';

/**
 * Public schema 2 lifecycle commands. Identity is the stable `memoryId`; the
 * transitions run through the typed storage writer, never the legacy Markdown
 * reader/writer. Archive/supersede are status + link transitions, not erasure.
 */
export function supersedeMemory(
  runtime: Runtime,
  scope: string,
  memoryId: string,
  replacementId: string,
  io: Io = console,
  { json = false }: { json?: boolean } = {},
): DocumentLifecycleResult {
  return supersedeDocument(runtime, scope, memoryId, replacementId, io, { json });
}

export function archiveMemory(
  runtime: Runtime,
  scope: string,
  memoryId: string,
  { force = false }: { force?: boolean } = {},
  io: Io = console,
  { json = false }: { json?: boolean } = {},
): DocumentLifecycleResult {
  return archiveDocument(runtime, scope, memoryId, { force }, io, { json });
}

export function closeMemory(
  runtime: Runtime,
  scope: string,
  memoryId: string,
  io: Io = console,
  { json = false }: { json?: boolean } = {},
): DocumentLifecycleResult {
  return closeDocument(runtime, scope, memoryId, io, { json });
}

/** Explicit user activation; the automatic capture path never calls this. */
export function activateMemory(
  runtime: Runtime,
  scope: string,
  memoryId: string,
  io: Io = console,
  { json = false }: { json?: boolean } = {},
): DocumentLifecycleResult {
  return activateDocument(runtime, scope, memoryId, io, { json });
}
