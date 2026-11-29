import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { ProjectSnapshot, Runtime } from '../../../types.js';
import { detectStorageLayout } from '../storage/storage-layout.js';
import { resolveProjectMemoryContext } from './project-memory-context.js';

/**
 * Memory-owned snapshot of one project's Memory root (schema 2). The workspace
 * area stays free of Memory imports: callers inject this provider into
 * `projectSnapshot` when they need the `memory` field. Only a managed schema 2
 * layout counts as initialized; legacy Markdown roots are reported as
 * uninitialized and fail closed inside the storage owners, never scanned here.
 */
export function projectMemorySnapshot(root: string, runtime?: Runtime): ProjectSnapshot['memory'] {
  if (runtime) {
    const context = resolveProjectMemoryContext(runtime, root);
    const memoryRoot = context.memoryRoot;
    const exists = existsSync(memoryRoot);
    // Only a bound central project (or the independent global personal root)
    // exposes initialized Memory. An unbound projection or a conflict never
    // counts as initialized, so no caller treats checkout content as facts.
    const readable = context.rootKind === 'global-personal' || context.resolution === 'bound';
    return {
      root: memoryRoot,
      exists,
      initialized: readable && exists && detectStorageLayout(memoryRoot) === 'managed',
    };
  }
  // A direct snapshot without runtime cannot prove central binding. Never
  // follow a projection symlink or inspect its storage layout in this mode.
  const link = join(root, '.agent-docs');
  return {
    root: link,
    exists: existsSync(link),
    initialized: false,
  };
}
