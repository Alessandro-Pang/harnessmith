import { centralProjectTaskRoot } from '../../lib/memory/project/central-store.js';
import {
  assertProjectMemoryContextWritable,
  resolveProjectMemoryContext,
} from '../../lib/memory/project/project-memory-context.js';
import type { Runtime, TaskRecord } from '../../types.js';

/**
 * Task commands own an independent file-based store beside the schema 2
 * Memory root: ledgers, progress and work-state routing never enter the
 * managed SQLite layout. A runtime and a bound central projectId are mandatory;
 * there is no checkout-local `.agent-docs` fallback for any Task read or write.
 */
export function taskMemoryRoot(runtime: Runtime | undefined, root: string): string {
  if (runtime === undefined) {
    throw new Error('Task commands require a runtime to resolve the central Task store');
  }
  const context = resolveProjectMemoryContext(runtime, root);
  assertProjectMemoryContextWritable(context);
  if (context.resolution !== 'bound' || !context.projectId) {
    throw new Error(
      'Task commands require a bound central project identity; initialize the central store first',
    );
  }
  return centralProjectTaskRoot(runtime, context.projectId);
}

export interface WritableTaskContext {
  /** Independent Task v4 store root (ledger/progress/work-state routing). */
  memoryRoot: string;
  /** Managed schema 2 Memory root of the same central project. */
  projectMemoryRoot: string;
  projectId: string;
  workspaceId: string | null;
}

/**
 * Mutating task commands resolve the writable central Task store. The bound
 * projectId is mandatory; `assertTaskIdentity` then fail-closes on any ledger
 * whose projectId or workspaceId does not match the current binding.
 */
export function writableTaskContext(
  runtime: Runtime | undefined,
  root: string,
): WritableTaskContext {
  if (runtime === undefined) {
    throw new Error('Task commands require a runtime to resolve the central Task store');
  }
  const context = resolveProjectMemoryContext(runtime, root);
  assertProjectMemoryContextWritable(context);
  if (context.resolution !== 'bound' || !context.projectId) {
    throw new Error(
      'Task commands require a bound central project identity; initialize the central store first',
    );
  }
  return {
    memoryRoot: centralProjectTaskRoot(runtime, context.projectId),
    projectMemoryRoot: context.memoryRoot,
    projectId: context.projectId,
    workspaceId: context.workspaceId,
  };
}

/** Fail closed when a ledger's workspace identity drifted from the binding. */
export function assertTaskIdentity(
  task: TaskRecord,
  identity: { projectId: string | null; workspaceId: string | null },
): void {
  if (
    !identity.projectId ||
    !identity.workspaceId ||
    task.projectId !== identity.projectId ||
    task.workspaceId !== identity.workspaceId
  ) {
    throw new Error(`Task workspace identity does not match the current binding: ${task.id}`);
  }
}
