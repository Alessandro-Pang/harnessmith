import type { TaskRecord } from '../../types.js';
import { readTaskRecordOnly } from './task-store.js';

/**
 * Task dependency contract (design §3.2 / WP5 T05-03). `blockedBy` only models
 * task dependencies inside one central project store: missing, self, cyclic and
 * cross-project references fail closed. `ready` is a pure derived read-only
 * query — it never starts a task, mutates status or inherits upstream evidence.
 */

export interface TaskDependencyIdentity {
  id: string;
  projectId: string;
  blockedBy: string[];
}

function readBlocker(root: string, id: string, memoryRoot: string, projectId: string): TaskRecord {
  let blocker: TaskRecord;
  try {
    blocker = readTaskRecordOnly(root, id, memoryRoot);
  } catch (error) {
    if (error instanceof Error && error.message === `Task does not exist: ${id}`) {
      throw new Error(`Task dependency does not exist: ${id}`);
    }
    throw error;
  }
  if (blocker.projectId !== projectId) {
    throw new Error(`Task dependency crosses project identity: ${id}`);
  }
  return blocker;
}

/**
 * Validate a proposed blockedBy list before it is written. Walks every reachable
 * dependency chain so a cycle anywhere behind the new edges is rejected, not
 * only a cycle that closes on the task itself.
 */
export function assertBlockedBy(
  task: TaskDependencyIdentity,
  root: string,
  memoryRoot: string,
): void {
  const declared = new Set<string>();
  for (const dependency of task.blockedBy) {
    if (dependency === task.id) {
      throw new Error(`Task dependency is self-referential: ${dependency}`);
    }
    if (declared.has(dependency)) {
      throw new Error(`Duplicate task dependency: ${dependency}`);
    }
    declared.add(dependency);
  }
  const visited = new Set<string>([task.id]);
  const pending = [...task.blockedBy];
  while (pending.length > 0) {
    const id = pending.pop() as string;
    if (visited.has(id)) {
      throw new Error(`Task dependency cycle detected at: ${id}`);
    }
    visited.add(id);
    const blocker = readBlocker(root, id, memoryRoot, task.projectId);
    pending.push(...blocker.blockedBy);
  }
}

/**
 * Pure readiness derivation: an open task is ready when every direct blocker is
 * complete. Missing/self/cross-project references fail closed; a blocker that is
 * merely blocked or in progress keeps the task not ready. No writes happen here.
 */
export function taskIsReady(task: TaskRecord, root: string, memoryRoot: string): boolean {
  if (task.status === 'complete' || task.status === 'superseded') return false;
  for (const dependency of task.blockedBy) {
    if (dependency === task.id) {
      throw new Error(`Task dependency is self-referential: ${dependency}`);
    }
    const blocker = readBlocker(root, dependency, memoryRoot, task.projectId);
    if (blocker.status !== 'complete') return false;
  }
  return true;
}
