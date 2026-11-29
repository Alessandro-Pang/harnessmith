import { existsSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { listFiles } from '../../lib/filesystem/file-discovery.js';
import { assertBlockedBy, taskIsReady } from '../../lib/task/task-dependencies.js';
import {
  assertTaskMutable,
  type DependTaskOptions,
  now,
  type TaskBaseOptions,
  taskSummary,
} from '../../lib/task/task-model.js';
import { outputTask } from '../../lib/task/task-output.js';
import {
  projectRoot,
  readTask,
  taskBelongsToCheckout,
  withTaskLock,
  writeTask,
} from '../../lib/task/task-store.js';
import type { Io, Runtime, TaskRecord, TaskSummary } from '../../types.js';
import { assertTaskIdentity, taskMemoryRoot, writableTaskContext } from './task-context.js';
import { assertSafeTaskRequest } from './task-lifecycle.js';

/** Replace a task's blockedBy list after fail-closed dependency validation. */
export function dependTask(
  { project = process.cwd(), id, blockedBy = [], json = false }: DependTaskOptions = {},
  io: Io = console,
  runtime?: Runtime,
): TaskRecord {
  assertSafeTaskRequest('Task dependency request', project, id, blockedBy);
  if (!id) throw new Error('Task id is required: --id <id>');
  const root = projectRoot(project);
  const context = writableTaskContext(runtime, root);
  return withTaskLock(
    root,
    id,
    () => {
      const { path, value: task, snapshot } = readTask(root, id, context.memoryRoot);
      assertTaskIdentity(task, context);
      assertTaskMutable(task);
      assertBlockedBy(
        { id: task.id, projectId: task.projectId, blockedBy },
        root,
        context.memoryRoot,
      );
      task.blockedBy = [...blockedBy];
      task.updated = now();
      writeTask(path, task, io, context.memoryRoot);
      outputTask(taskSummary(task, snapshot), json, io);
      return task;
    },
    { memoryRoot: context.memoryRoot },
  );
}

/**
 * Pure derived read-only query: list open tasks whose blockers are all
 * complete. It never starts a task, changes status or inherits evidence.
 */
export function readyTasks(
  { project = process.cwd(), json = false }: TaskBaseOptions = {},
  io: Io = console,
  runtime?: Runtime,
): TaskSummary[] {
  assertSafeTaskRequest('Task ready request', project);
  const root = projectRoot(project);
  const memoryRoot = taskMemoryRoot(runtime, root);
  const working = join(memoryRoot, 'working');
  if (!existsSync(working)) {
    outputTask([], json, io);
    return [];
  }
  const ready = listFiles(working)
    .filter((path) => basename(path) === 'task.json')
    .map((path) => basename(dirname(path)))
    .filter((id) => taskBelongsToCheckout(root, id, memoryRoot))
    .map((id) => readTask(root, id, memoryRoot))
    .filter(({ value }) => taskIsReady(value, root, memoryRoot))
    .map(({ value, snapshot }) => taskSummary(value, snapshot))
    .sort((a, b) => b.updated.localeCompare(a.updated));
  outputTask(ready, json, io);
  return ready;
}
