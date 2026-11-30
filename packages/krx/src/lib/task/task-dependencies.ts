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
  // DFS with an explicit active path: a node reached again through another
  // branch (diamond/converging chains) is only a cycle while it is still on
  // the current path (`visiting`); fully explored nodes (`visited`) are shared
  // ancestors, not cycles. Iterative frames keep deep chains off the JS stack.
  const visited = new Set<string>();
  const visiting = new Set<string>([task.id]);
  const frames: Array<{ id: string; dependencies: string[]; index: number }> = [];
  const enter = (id: string): void => {
    if (visiting.has(id)) {
      throw new Error(`Task dependency cycle detected at: ${id}`);
    }
    if (visited.has(id)) return;
    const blocker = readBlocker(root, id, memoryRoot, task.projectId);
    visiting.add(id);
    frames.push({ id, dependencies: blocker.blockedBy, index: 0 });
  };
  // Synthetic root: the task's direct blockers are expanded one branch at a
  // time by the same loop, so a sibling dependency (b blockedBy a) is never
  // mistaken for a cycle just because both roots were entered up front.
  frames.push({ id: task.id, dependencies: task.blockedBy, index: 0 });
  while (frames.length > 0) {
    const frame = frames[frames.length - 1] as {
      id: string;
      dependencies: string[];
      index: number;
    };
    if (frame.index >= frame.dependencies.length) {
      visiting.delete(frame.id);
      visited.add(frame.id);
      frames.pop();
      continue;
    }
    enter(frame.dependencies[frame.index] as string);
    frame.index += 1;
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
