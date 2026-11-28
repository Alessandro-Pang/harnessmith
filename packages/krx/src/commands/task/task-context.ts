import {
  assertProjectMemoryContextWritable,
  resolveProjectMemoryContext,
} from '../../lib/memory/project/project-memory-context.js';
import type { Runtime } from '../../types.js';

/**
 * Task commands resolve the same ProjectMemoryContext as the memory writers,
 * so ledger, progress, and core share one central memory root. A runtime is
 * mandatory: there is no checkout-local Memory fallback.
 */
export function taskMemoryRoot(runtime: Runtime | undefined, root: string): string {
  if (runtime === undefined) {
    throw new Error('Task commands require a runtime to resolve the central Memory root');
  }
  return resolveProjectMemoryContext(runtime, root).memoryRoot;
}

export function writableTaskMemoryRoot(runtime: Runtime | undefined, root: string): string {
  if (runtime === undefined) {
    throw new Error('Task commands require a runtime to resolve the central Memory root');
  }
  const context = resolveProjectMemoryContext(runtime, root);
  assertProjectMemoryContextWritable(context);
  return context.memoryRoot;
}
