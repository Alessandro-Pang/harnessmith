import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { centralProjectFixture } from '../../../__tests__/helpers/central-project-memory.js';
import { capturedIo, first } from '../../../__tests__/helpers/harness.js';
import type { BackupResourceContent } from '../../../lib/backup/bundle/backup-contract.js';
import { taskTransferContent } from '../../../lib/backup/bundle/task-transfer.js';
import { transferredTaskEntries } from '../../../lib/backup/restore/task-restore.js';
import { readTransferBrief } from '../../../lib/backup/restore/task-transfer-brief.js';
import {
  readTask,
  taskDirectory,
  taskPath,
  writeTaskWithProgress,
} from '../../../lib/task/task-store.js';
import type { TaskVerifier } from '../../../types.js';
import { checkpointTask, initTask } from '../task.js';
import { dependTask } from '../task-dependencies.js';
import { verifyAcceptance } from '../task-verification.js';

const verifier: TaskVerifier = {
  kind: 'test',
  command: process.execPath,
  args: ['-e', 'process.exit(0)'],
  scopes: ['verification.txt'],
};

function briefResource(content: string): BackupResourceContent {
  return { path: 'transfer/source-task.json', content } as unknown as BackupResourceContent;
}

test('transfer schema 2 carries criterion verifier and blockedBy; restore resets identity and acceptance', () => {
  const source = centralProjectFixture();
  writeFileSync(join(source.projectRoot, 'verification.txt'), 'scope\n');
  initTask(
    source.centralRuntime,
    { project: source.projectRoot, id: 'upstream', objective: 'Upstream', acceptance: ['Done'] },
    capturedIo(),
  );
  initTask(
    source.centralRuntime,
    {
      project: source.projectRoot,
      id: 'source-task',
      objective: 'Transfer me',
      acceptance: [JSON.stringify({ description: 'Mechanical proof', verifier })],
      nextAction: 'Reverify on the target',
    },
    capturedIo(),
  );
  dependTask(
    { project: source.projectRoot, id: 'source-task', blockedBy: ['upstream'] },
    capturedIo(),
    source.centralRuntime,
  );
  const sourceTask = readTask(source.projectRoot, 'source-task', source.taskRoot).value;
  const brief = readTransferBrief(briefResource(taskTransferContent(sourceTask)));
  expect(brief.schemaVersion).toBe(2);
  expect(first(brief.acceptance).verifier).toEqual(verifier);
  expect(brief.blockedBy).toEqual(['upstream']);

  const target = centralProjectFixture();
  const core = readFileSync(join(target.taskRoot, 'core.md'), 'utf8');
  const restored = transferredTaskEntries(
    target.centralRuntime,
    target.projectRoot,
    brief,
    'transfer-new-task',
    core,
    target.taskRoot,
  );
  expect(restored.task.schemaVersion).toBe(4);
  expect(restored.task.projectId).toBe(target.binding.projectId);
  expect(restored.task.workspaceId).toBe(target.binding.workspaceId);
  expect(restored.task.projectRoot).toBe(target.projectRoot);
  expect(restored.task.projectId).not.toBe(source.binding.projectId);
  expect(restored.task.workspaceId).not.toBe(source.binding.workspaceId);
  // Acceptance is reset; the verifier survives; source dependencies are not inherited.
  expect(restored.task.blockedBy).toEqual([]);
  expect(first(restored.task.acceptance).status).toBe('pending');
  expect(first(restored.task.acceptance).evidence).toEqual([]);
  expect(first(restored.task.acceptance).verifier).toEqual(verifier);
  expect(restored.task.checkpoints).toEqual([]);
  const ledgerEntry = restored.entries.find((entry) => entry.path.endsWith('task.json'));
  expect(JSON.parse(ledgerEntry?.content ?? '{}').workspaceId).toBe(target.binding.workspaceId);
});

test('readTransferBrief rejects schema 1 with the stable unsupported-schema contract', () => {
  const legacy = JSON.stringify({
    format: 'kyrbis-task-transfer',
    schemaVersion: 1,
    sourceTaskId: 'source-task',
    objective: 'Old transfer',
    nextAction: 'Continue',
    acceptance: [{ id: 'criterion-1', description: 'Proof' }],
    checkpoints: [],
  });
  assert.throws(
    () => readTransferBrief(briefResource(legacy)),
    /Unsupported schema for Task transfer brief: found 1, expected 2/,
  );
});

test('readTransferBrief rejects a malformed verifier and duplicate blockedBy', () => {
  const base = {
    format: 'kyrbis-task-transfer',
    schemaVersion: 2,
    sourceTaskId: 'source-task',
    objective: 'Transfer',
    nextAction: 'Continue',
    blockedBy: [],
    checkpoints: [],
  };
  assert.throws(
    () =>
      readTransferBrief(
        briefResource(
          JSON.stringify({
            ...base,
            acceptance: [{ id: 'criterion-1', description: 'Proof', verifier: { kind: 'bogus' } }],
          }),
        ),
      ),
    /Invalid transfer acceptance verifier/,
  );
  assert.throws(
    () =>
      readTransferBrief(
        briefResource(
          JSON.stringify({
            ...base,
            acceptance: [{ id: 'criterion-1', description: 'Proof' }],
            blockedBy: ['dep', 'dep'],
          }),
        ),
      ),
    /Invalid transfer blockedBy/,
  );
});

test('transfer round-trip preserves the verifier and requires re-executing acceptance', () => {
  const source = centralProjectFixture();
  writeFileSync(join(source.projectRoot, 'verification.txt'), 'scope\n');
  initTask(
    source.centralRuntime,
    {
      project: source.projectRoot,
      id: 'source-task',
      objective: 'Round trip',
      acceptance: [JSON.stringify({ description: 'Mechanical proof', verifier })],
      nextAction: 'Reverify',
    },
    capturedIo(),
  );
  checkpointTask(
    { project: source.projectRoot, id: 'source-task', summary: 'Exported' },
    capturedIo(),
    source.centralRuntime,
  );
  const sourceTask = readTask(source.projectRoot, 'source-task', source.taskRoot).value;
  const brief = readTransferBrief(briefResource(taskTransferContent(sourceTask)));

  // A fresh target checkout with its own central store adopts the brief through
  // the Task owner interface. The independent Task store receives the ledger;
  // the managed schema 2 Memory root never receives Task files.
  const target = centralProjectFixture();
  writeFileSync(join(target.projectRoot, 'verification.txt'), 'scope\n');
  const core = readFileSync(join(target.taskRoot, 'core.md'), 'utf8');
  const restored = transferredTaskEntries(
    target.centralRuntime,
    target.projectRoot,
    brief,
    'transfer-round-trip',
    core,
    target.taskRoot,
  );
  const taskFile = taskPath(target.projectRoot, restored.task.id, target.taskRoot);
  const progressFile = join(
    taskDirectory(target.projectRoot, restored.task.id, target.taskRoot),
    'progress.md',
  );
  const progressEntry = restored.entries.find((entry) => entry.path.endsWith('progress.md'));
  writeTaskWithProgress(
    taskFile,
    restored.task,
    progressFile,
    progressEntry?.content ?? '',
    capturedIo(),
    target.taskRoot,
  );
  const loaded = readTask(target.projectRoot, restored.task.id, target.taskRoot).value;
  expect(loaded.projectId).toBe(target.binding.projectId);
  expect(loaded.workspaceId).toBe(target.binding.workspaceId);
  expect(loaded.workspaceId).not.toBe(source.binding.workspaceId);
  expect(first(loaded.acceptance).status).toBe('pending');
  expect(first(loaded.acceptance).evidence).toEqual([]);
  expect(first(loaded.acceptance).verifier).toEqual(verifier);
  expect(existsSync(join(target.memoryRoot, 'working'))).toBe(false);

  // The restored task is not complete until acceptance is re-executed locally.
  const verified = verifyAcceptance(
    { project: target.projectRoot, id: restored.task.id, criterion: 'criterion-1' },
    capturedIo(),
    target.centralRuntime,
  );
  expect(first(verified.acceptance).status).toBe('passed');
  expect(first(first(verified.acceptance).evidence).workspaceId).toBe(target.binding.workspaceId);
});
