import {
  assertProjectMemoryContextWritable,
  resolveProjectMemoryContext,
} from '../../lib/memory/project-memory-context.js';
import type { Runtime } from '../../types.js';

/**
 * Task commands keep the legacy `<project>/.agent-docs` layout when no runtime
 * is supplied. With a runtime they resolve the same ProjectMemoryContext as
 * the memory writers, so ledger, progress, and core share one memory root.
 */
export function taskMemoryRoot(runtime: Runtime | undefined, root: string): string | undefined {
  if (runtime === undefined) return undefined;
  return resolveProjectMemoryContext(runtime, root).memoryRoot;
}

export function writableTaskMemoryRoot(
  runtime: Runtime | undefined,
  root: string,
): string | undefined {
  if (runtime === undefined) return undefined;
  const context = resolveProjectMemoryContext(runtime, root);
  assertProjectMemoryContextWritable(context);
  return context.memoryRoot;
}
