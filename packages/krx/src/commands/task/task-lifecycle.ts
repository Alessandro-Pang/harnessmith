import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { assertSafePath } from '@kyrbis/shared/filesystem/path';
import { updateFrontmatter } from '../../lib/contract/frontmatter.js';
import { assertNoHighConfidenceSecret } from '../../lib/security/secret-hygiene.js';
import { assertTaskCanComplete, captureTaskEvidence } from '../../lib/task/task-evidence.js';
import {
  assertTaskMutable,
  type CheckpointOptions,
  isCheckpointStatus,
  isTaskStatus,
  now,
  progressDocument,
  taskSummary,
  updateProgressFrontmatter,
} from '../../lib/task/task-model.js';
import { outputTask } from '../../lib/task/task-output.js';
import {
  projectRoot,
  readTask,
  readTaskProgress,
  taskDirectory,
  withTaskLock,
  writeTaskWithProgress,
} from '../../lib/task/task-store.js';
import type { Io, Runtime, TaskCheckpoint, TaskRecord } from '../../types.js';
import {
  assertTaskIdentity,
  type WritableTaskContext,
  writableTaskContext,
} from './task-context.js';

export function assertSafeTaskRequest(
  subject: string,
  ...values: Array<string | string[] | undefined>
) {
  assertNoHighConfidenceSecret(
    values.flatMap((value) => (Array.isArray(value) ? value : [value])),
    subject,
  );
}

function checkpointTaskAtRoot(
  root: string,
  id: string,
  { summary, nextAction, status, evidence = [], json = false }: CheckpointOptions,
  io: Io,
  loaded: ReturnType<typeof readTask> | undefined,
  context: WritableTaskContext,
): TaskRecord {
  const memoryRoot = context.memoryRoot;
  const normalizedSummary = summary?.trim() || '';
  const { path, value: task, snapshot } = loaded ?? readTask(root, id, memoryRoot);
  assertTaskIdentity(task, context);
  assertTaskMutable(task);
  const time = now();
  const checkpoint: TaskCheckpoint = {
    time,
    summary: normalizedSummary,
    evidence: captureTaskEvidence(evidence, snapshot, time, task.id, null, task.workspaceId),
  };
  if (nextAction !== undefined) checkpoint.nextAction = nextAction;
  task.checkpoints.push(checkpoint);
  task.updated = time;
  if (nextAction !== undefined) task.nextAction = nextAction;
  if (status) task.status = status;
  const progressPath = join(taskDirectory(root, id, memoryRoot), 'progress.md');
  assertSafePath(memoryRoot, progressPath);
  let progress = existsSync(progressPath)
    ? readTaskProgress(root, progressPath, memoryRoot)
    : progressDocument(task, 'agent');
  progress = updateFrontmatter(progress, updateProgressFrontmatter(task, time));
  writeTaskWithProgress(
    path,
    task,
    progressPath,
    `${progress}## ${time}\n\n${normalizedSummary}\n\n`,
    io,
    memoryRoot,
  );
  outputTask(taskSummary(task, snapshot), json, io);
  return task;
}

export function checkpointTask(
  {
    project = process.cwd(),
    id,
    summary,
    nextAction,
    status,
    evidence = [],
    json = false,
  }: CheckpointOptions = {},
  io: Io = console,
  runtime?: Runtime,
): TaskRecord {
  assertSafeTaskRequest(
    'Task checkpoint request',
    project,
    id,
    summary,
    nextAction,
    status,
    evidence,
  );
  if (!id) throw new Error('Task id is required: --id <id>');
  if (!summary?.trim()) throw new Error('Checkpoint summary is required: --summary <text>');
  if (status && !isTaskStatus(status)) throw new Error(`Invalid task status: ${status}`);
  if (status && !isCheckpointStatus(status))
    throw new Error(`Checkpoint cannot close a task; use task close --status ${status}`);
  const root = projectRoot(project);
  const context = writableTaskContext(runtime, root);
  return withTaskLock(
    root,
    id,
    () =>
      checkpointTaskAtRoot(
        root,
        id,
        { summary, nextAction, status, evidence, json },
        io,
        undefined,
        context,
      ),
    { memoryRoot: context.memoryRoot },
  );
}

export function closeTask(
  options: CheckpointOptions = {},
  io: Io = console,
  runtime?: Runtime,
): TaskRecord {
  const status = options.status || 'complete';
  assertSafeTaskRequest(
    'Task closure request',
    options.project,
    options.id,
    options.summary,
    options.nextAction,
    status,
    options.evidence,
  );
  if (!['complete', 'blocked', 'superseded'].includes(status))
    throw new Error(`Invalid closing status: ${status}`);
  if (!options.id) throw new Error('Task id is required: --id <id>');
  if (!options.summary?.trim()) throw new Error('Checkpoint summary is required: --summary <text>');
  const nextAction = options.nextAction?.trim();
  if (status === 'blocked' && !nextAction)
    throw new Error('Blocked closure requires a next action: --next <text>');
  const root = projectRoot(options.project || process.cwd());
  const context = writableTaskContext(runtime, root);
  return withTaskLock(
    root,
    options.id,
    () => {
      const loaded = readTask(root, options.id as string, context.memoryRoot);
      const { value: task, snapshot } = loaded;
      assertTaskIdentity(task, context);
      assertTaskMutable(task);
      if (status === 'complete') assertTaskCanComplete(task, snapshot);
      return checkpointTaskAtRoot(
        root,
        options.id as string,
        { ...options, ...(nextAction !== undefined ? { nextAction } : {}), status },
        io,
        loaded,
        context,
      );
    },
    { memoryRoot: context.memoryRoot },
  );
}
