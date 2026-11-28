import { existsSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { listFiles } from '../../lib/filesystem/file-discovery.js';
import { initializeProjectMemory } from '../../lib/project/project-memory.js';
import {
  assertPortableTaskId,
  defaultTaskId,
  type InitTaskOptions,
  now,
  progressDocument,
  type TaskBaseOptions,
  taskSummary,
} from '../../lib/task/task-model.js';
import { outputTask } from '../../lib/task/task-output.js';
import {
  projectRoot,
  readTask,
  taskBelongsToCheckout,
  taskDirectory,
  taskPath,
  withTaskLock,
  writeTaskWithProgress,
} from '../../lib/task/task-store.js';
import { projectSnapshot } from '../../lib/workspace/project-snapshot.js';
import type { Io, Runtime, TaskRecord, TaskSummary } from '../../types.js';
import { taskMemoryRoot } from './task-context.js';
import { assertSafeTaskRequest } from './task-lifecycle.js';

export { checkpointTask, closeTask } from './task-lifecycle.js';

export function initTask(
  runtime: Runtime,
  {
    project = process.cwd(),
    id,
    objective,
    acceptance = [],
    nextAction = '',
    json = false,
  }: InitTaskOptions = {},
  io: Io = console,
): TaskRecord {
  assertSafeTaskRequest(
    'Task initialization request',
    project,
    id,
    objective,
    nextAction,
    acceptance,
  );
  if (!objective?.trim()) throw new Error('Task objective is required: --objective <text>');
  if (acceptance.length === 0)
    throw new Error('At least one acceptance criterion is required: --accept <text>');
  const taskId = id || defaultTaskId(objective);
  assertPortableTaskId(taskId);
  const criteria = acceptance.map((description) => description.trim());
  if (criteria.some((description) => !description))
    throw new Error('Acceptance criteria must not be empty');
  const root = projectRoot(project);
  const { memoryRoot } = initializeProjectMemory(runtime, root);
  return withTaskLock(
    root,
    taskId,
    () => {
      const path = taskPath(root, taskId, memoryRoot);
      if (existsSync(path)) throw new Error(`Task already exists: ${taskId}`);
      const created = now();
      const snapshot = projectSnapshot(root);
      const task: TaskRecord = {
        schemaVersion: 3,
        id: taskId,
        objective: objective.trim(),
        status: 'in_progress',
        created,
        updated: created,
        projectRoot: root,
        nextAction,
        baseline: { branch: snapshot.branch, head: snapshot.head, dirty: snapshot.dirty },
        acceptance: criteria.map((description, index) => ({
          id: `criterion-${index + 1}`,
          description,
          status: 'pending',
          evidence: [],
        })),
        checkpoints: [],
      };
      writeTaskWithProgress(
        path,
        task,
        join(taskDirectory(root, taskId, memoryRoot), 'progress.md'),
        progressDocument(task, runtime.owner),
        io,
        memoryRoot,
      );
      outputTask(taskSummary(task, snapshot), json, io);
      return task;
    },
    { create: true, memoryRoot },
  );
}

export function taskStatus(
  { project = process.cwd(), id, json = false }: TaskBaseOptions = {},
  io: Io = console,
  runtime?: Runtime,
): TaskRecord | TaskSummary[] {
  assertSafeTaskRequest('Task status request', project, id);
  const root = projectRoot(project);
  const memoryRoot = taskMemoryRoot(runtime, root);
  if (id) {
    const { value: task, snapshot } = readTask(root, id, memoryRoot);
    outputTask(taskSummary(task, snapshot), json, io);
    return task;
  }
  const working = join(memoryRoot, 'working');
  if (!existsSync(working)) {
    outputTask([], json, io);
    return [];
  }
  const tasks = listFiles(working)
    .filter((path) => basename(path) === 'task.json')
    .map((path) => basename(dirname(path)))
    .filter((id) => taskBelongsToCheckout(root, id, memoryRoot))
    .map((id) => readTask(root, id, memoryRoot))
    .map(({ value, snapshot }) => taskSummary(value, snapshot))
    .sort((a, b) => b.updated.localeCompare(a.updated));
  outputTask(tasks, json, io);
  return tasks;
}
