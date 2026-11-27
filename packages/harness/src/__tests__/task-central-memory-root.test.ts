import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { progressDocument } from '../lib/task/task-model.js';
import {
  readTask,
  readTaskProgress,
  taskDirectory,
  taskPath,
  withTaskLock,
  writeTask,
  writeTaskWithProgress,
} from '../lib/task/task-store.js';
import type { TaskRecord } from '../types.js';
import { centralProjectFixture } from './helpers/central-project-memory.js';
import { capturedIo } from './helpers/harness.js';

function centralTask(projectRoot: string, id: string): TaskRecord {
  const created = '2026-11-22T00:00:00.000Z';
  return {
    schemaVersion: 3,
    id,
    objective: 'Write task state into the resolved memory root',
    status: 'in_progress',
    created,
    updated: created,
    projectRoot,
    nextAction: 'Continue in the central root',
    baseline: { branch: null, head: null, dirty: null },
    acceptance: [{ id: 'criterion-1', description: 'Safe', status: 'pending', evidence: [] }],
    checkpoints: [],
  };
}

test('taskDirectory and taskPath honor an explicit memory root while legacy stays unchanged', () => {
  const { projectRoot, memoryRoot } = centralProjectFixture();
  const id = 'explicit-root-task';
  expect(taskDirectory(projectRoot, id, memoryRoot)).toBe(join(memoryRoot, 'working', id));
  expect(taskPath(projectRoot, id, memoryRoot)).toBe(join(memoryRoot, 'working', id, 'task.json'));
  expect(taskDirectory(projectRoot, id)).toBe(join(projectRoot, '.agent-docs', 'working', id));
  expect(taskPath(projectRoot, id)).toBe(
    join(projectRoot, '.agent-docs', 'working', id, 'task.json'),
  );
  assert.throws(() => taskDirectory(projectRoot, '../escape', memoryRoot), /invalid task id/i);
});

test('writeTaskWithProgress writes ledger, progress, and core only into the explicit memory root', () => {
  const { projectRoot, memoryRoot } = centralProjectFixture();
  const task = centralTask(projectRoot, 'coordinated-central-task');
  const taskFile = taskPath(projectRoot, task.id, memoryRoot);
  const progressFile = join(taskDirectory(projectRoot, task.id, memoryRoot), 'progress.md');
  const legacyCoreBefore = readFileSync(join(projectRoot, '.agent-docs', 'core.md'), 'utf8');

  writeTaskWithProgress(
    taskFile,
    task,
    progressFile,
    progressDocument(task, 'test-owner'),
    capturedIo(),
    memoryRoot,
  );

  expect(existsSync(taskFile)).toBe(true);
  expect(existsSync(progressFile)).toBe(true);
  expect(readFileSync(join(memoryRoot, 'core.md'), 'utf8')).toContain(
    `memory:working/${task.id}/progress`,
  );
  expect(existsSync(join(projectRoot, '.agent-docs', 'working', task.id))).toBe(false);
  expect(readFileSync(join(projectRoot, '.agent-docs', 'core.md'), 'utf8')).toBe(legacyCoreBefore);

  const loaded = readTask(projectRoot, task.id, memoryRoot);
  expect(loaded.path).toBe(taskFile);
  expect(loaded.value.projectRoot).toBe(projectRoot);
  expect(loaded.snapshot.root).toBe(projectRoot);
  expect(readTaskProgress(projectRoot, progressFile, memoryRoot)).toContain(task.objective);
  assert.throws(() => readTask(projectRoot, task.id), /does not exist/i);
});

test('writeTask updates the ledger in the explicit memory root and rejects forged canonical paths', () => {
  const { projectRoot, memoryRoot } = centralProjectFixture();
  const task = centralTask(projectRoot, 'single-write-central-task');
  const taskFile = taskPath(projectRoot, task.id, memoryRoot);
  const progressFile = join(taskDirectory(projectRoot, task.id, memoryRoot), 'progress.md');
  writeTaskWithProgress(
    taskFile,
    task,
    progressFile,
    progressDocument(task, 'test-owner'),
    capturedIo(),
    memoryRoot,
  );

  task.nextAction = 'Updated inside the central root';
  writeTask(taskFile, task, capturedIo(), memoryRoot);
  expect(readTask(projectRoot, task.id, memoryRoot).value.nextAction).toBe(
    'Updated inside the central root',
  );

  const forged = join(projectRoot, '.agent-docs', 'working', task.id, 'task.json');
  assert.throws(() => writeTask(forged, task, capturedIo(), memoryRoot), /canonical path/i);
  assert.throws(() => writeTask(taskFile, task, capturedIo()), /canonical path/i);
});

test('withTaskLock locks the task directory inside the explicit memory root', () => {
  const { projectRoot, memoryRoot } = centralProjectFixture();
  const id = 'locked-central-task';
  assert.throws(() => withTaskLock(projectRoot, id, () => undefined), /does not exist/i);
  const result = withTaskLock(
    projectRoot,
    id,
    () => {
      expect(existsSync(taskDirectory(projectRoot, id, memoryRoot))).toBe(true);
      return 'locked';
    },
    { create: true, memoryRoot },
  );
  expect(result).toBe('locked');
  expect(existsSync(join(projectRoot, '.agent-docs', 'working', id))).toBe(false);
});
