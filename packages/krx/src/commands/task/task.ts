import { existsSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { listFiles } from '../../lib/filesystem/file-discovery.js';
import { centralProjectTaskRoot } from '../../lib/memory/project/central-store.js';
import { resolveProjectMemoryContext } from '../../lib/memory/project/project-memory-context.js';
import { ensureCentralProjectContext } from '../../lib/project/project-central-context.js';
import { initializeTaskStoreSkeleton } from '../../lib/project/task-store-skeleton.js';
import { assertBlockedBy } from '../../lib/task/task-dependencies.js';
import {
  assertPortableTaskId,
  defaultTaskId,
  type InitTaskOptions,
  now,
  parseAcceptanceInput,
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
import { assertVerifierBindingAcknowledged } from '../../lib/task/task-verifier.js';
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
    blockedBy = [],
    json = false,
    acknowledgeVerifier = false,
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
    blockedBy,
  );
  if (!objective?.trim()) throw new Error('Task objective is required: --objective <text>');
  if (acceptance.length === 0)
    throw new Error('At least one acceptance criterion is required: --accept <text>');
  const taskId = id || defaultTaskId(objective);
  assertPortableTaskId(taskId);
  const criteria = acceptance.map((entry) => parseAcceptanceInput(entry));
  if (criteria.some(({ description }) => !description))
    throw new Error('Acceptance criteria must not be empty');
  for (const { verifier } of criteria) {
    if (verifier) assertVerifierBindingAcknowledged(verifier, acknowledgeVerifier);
  }
  const root = projectRoot(project);
  // Ensure the central binding/store/record and the managed schema 2 Memory
  // root, then initialize the independent Task store beside it. Task ledgers
  // and progress never enter the Memory DB or the managed Memory layout.
  ensureCentralProjectContext(runtime, root);
  const context = resolveProjectMemoryContext(runtime, root);
  if (context.resolution !== 'bound' || !context.projectId || !context.workspaceId) {
    throw new Error('Task initialization requires a bound central project identity');
  }
  const { projectId, workspaceId } = context;
  const memoryRoot = centralProjectTaskRoot(runtime, projectId);
  const skeleton = initializeTaskStoreSkeleton(runtime, root, memoryRoot);
  try {
    return withTaskLock(
      root,
      taskId,
      () => {
        const path = taskPath(root, taskId, memoryRoot);
        if (existsSync(path)) throw new Error(`Task already exists: ${taskId}`);
        const created = now();
        const snapshot = projectSnapshot(root);
        const task: TaskRecord = {
          schemaVersion: 4,
          id: taskId,
          objective: objective.trim(),
          status: 'in_progress',
          created,
          updated: created,
          projectRoot: root,
          projectId,
          workspaceId,
          nextAction,
          baseline: { branch: snapshot.branch, head: snapshot.head, dirty: snapshot.dirty },
          blockedBy: [...blockedBy],
          acceptance: criteria.map(({ description, verifier }, index) => ({
            id: `criterion-${index + 1}`,
            description,
            ...(verifier === undefined ? {} : { verifier }),
            status: 'pending',
            evidence: [],
          })),
          checkpoints: [],
        };
        assertBlockedBy(task, root, memoryRoot);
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
  } catch (error) {
    // Only the work-state scaffolding this call created is restored; the
    // durable central context and schema 2 Memory root keep their own owners.
    const rollbackErrors: string[] = [];
    skeleton.rollback(rollbackErrors);
    if (rollbackErrors.length > 0) {
      throw new Error(
        `Task initialization failed and rollback was incomplete: ${String(error)}; unresolved recovery path: ${rollbackErrors.join('; ')}`,
        { cause: error instanceof Error ? error : undefined },
      );
    }
    throw error;
  }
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
