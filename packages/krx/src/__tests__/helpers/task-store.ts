import { taskMemoryRoot } from '../../commands/task/task-context.js';
import type { Runtime } from '../../types.js';

/**
 * Resolve the independent Task v4 store root through the public Task owner
 * interface. Schema 2 fixtures keep the managed Memory root separate; Task
 * ledgers, progress and work-state routing live in this sibling root.
 */
export function resolveTaskRoot(runtime: Runtime, projectRoot: string): string {
  return taskMemoryRoot(runtime, projectRoot);
}
