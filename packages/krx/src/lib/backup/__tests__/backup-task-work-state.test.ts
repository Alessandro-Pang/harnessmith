import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { seedStorageFinding } from '../../../__tests__/helpers/backup-sync.js';
import { centralProjectFixture } from '../../../__tests__/helpers/central-project-memory.js';
import { capturedIo, first, harnessRuntime } from '../../../__tests__/helpers/harness.js';
import { captureHandoffStorageCommand } from '../../../commands/memory/memory-handoff-claims.js';
import { initTask } from '../../../commands/task/task.js';
import { closeTask } from '../../../commands/task/task-lifecycle.js';
import { verifyAcceptance } from '../../../commands/task/task-verification.js';
import type { Runtime, TaskVerifier } from '../../../types.js';
import {
  centralProjectMemoryRoot,
  centralProjectTaskRoot,
} from '../../memory/project/central-store.js';
import { readProjectBinding } from '../../memory/project/project-registry-files.js';
import { openStorageDb } from '../../memory/storage/storage-db.js';
import { readTask, taskPath } from '../../task/task-store.js';
import { exportProjectBackup, inspectProjectBackup } from '../bundle/backup-export.js';
import { applyProjectBackupRestore, planProjectBackupRestore } from '../restore/backup-restore.js';

const verifier: TaskVerifier = {
  kind: 'test',
  command: process.execPath,
  args: ['-e', 'process.exit(0)'],
  scopes: ['verification.txt'],
};

function seedActiveTask(fixture: ReturnType<typeof centralProjectFixture>, id: string): void {
  writeFileSync(join(fixture.projectRoot, 'verification.txt'), 'scope\n');
  initTask(
    fixture.centralRuntime,
    {
      project: fixture.projectRoot,
      id,
      objective: `Objective for ${id}`,
      acceptance: [JSON.stringify({ description: 'Mechanical proof', verifier })],
      nextAction: 'Continue the work',
    },
    capturedIo(),
  );
}

function seedClosedTask(fixture: ReturnType<typeof centralProjectFixture>, id: string): void {
  writeFileSync(join(fixture.projectRoot, 'verification.txt'), 'scope\n');
  initTask(
    fixture.centralRuntime,
    {
      project: fixture.projectRoot,
      id,
      objective: `Closed ${id}`,
      acceptance: [JSON.stringify({ description: 'Mechanical proof', verifier })],
      nextAction: 'Continue the work',
    },
    capturedIo(),
  );
  verifyAcceptance(
    { project: fixture.projectRoot, id, criterion: 'criterion-1' },
    capturedIo(),
    fixture.centralRuntime,
  );
  closeTask(
    { project: fixture.projectRoot, id, summary: 'Closed for export', status: 'complete' },
    capturedIo(),
    fixture.centralRuntime,
  );
}

/** A fresh, unbound restore device with its own central store. */
function freshTarget(sourceRoot: string): { runtime: Runtime; projectRoot: string } {
  const runtime = harnessRuntime(join(sourceRoot, 'restore-device'), {
    projectMemoryStore: join(sourceRoot, 'restore-store'),
  });
  const projectRoot = join(sourceRoot, 'fresh-device');
  mkdirSync(projectRoot, { recursive: true });
  return { runtime, projectRoot };
}

test('project export reads Tasks from the central Task root and restore re-creates them there', () => {
  const source = centralProjectFixture();
  seedActiveTask(source, 'source-task');
  seedClosedTask(source, 'closed-task');
  captureHandoffStorageCommand(
    source.centralRuntime,
    source.projectRoot,
    {
      session: 'workstream-a',
      taskId: 'source-task',
      title: 'Recovery snapshot',
      objective: 'Objective for source-task',
      completed: 'Setup done',
      next: 'Continue the work',
      reason: 'manual',
    },
    capturedIo(),
  );

  const bundleRoot = join(source.root, 'bundle');
  const manifest = exportProjectBackup({
    runtime: source.centralRuntime,
    projectRoot: source.projectRoot,
    output: bundleRoot,
  });
  const paths = manifest.resources.map((resource) => resource.path);
  expect(paths).toContain('transfer/source-task.json');
  expect(
    paths.some((path) => /^_archive\/\d{4}\/\d{2}\/closed-tasks\/closed-task\.json$/.test(path)),
  ).toBe(true);
  expect(paths.some((path) => path.startsWith('transfer/handoffs/'))).toBe(true);
  // The legacy Memory-root working directory is never the Task source.
  expect(existsSync(join(source.memoryRoot, 'working'))).toBe(false);

  const target = freshTarget(source.root);
  const proposal = planProjectBackupRestore({
    runtime: target.runtime,
    bundleRoot,
    projectRoot: target.projectRoot,
  });
  expect(proposal.kind).toBe('work-state');
  const result = applyProjectBackupRestore({
    runtime: target.runtime,
    bundleRoot,
    projectRoot: target.projectRoot,
    proposalId: proposal.proposalId,
    io: capturedIo(),
  });
  expect(result.status).toBe('complete');
  expect(result.taskIds.length).toBe(1);

  const binding = readProjectBinding(target.runtime.stateRoot, target.projectRoot);
  expect(binding?.projectId).toBe(source.binding.projectId);
  if (!binding) throw new Error('Expected target project binding');
  const targetTaskRoot = centralProjectTaskRoot(target.runtime, binding.projectId);
  const targetMemoryRoot = centralProjectMemoryRoot(target.runtime, binding.projectId);
  const restoredId = first(result.taskIds);
  const restored = readTask(target.projectRoot, restoredId, targetTaskRoot).value;
  expect(restored.projectId).toBe(binding.projectId);
  expect(restored.workspaceId).toBe(binding.workspaceId);
  expect(restored.workspaceId).not.toBe(source.binding.workspaceId);
  expect(first(restored.acceptance).status).toBe('pending');
  expect(first(restored.acceptance).evidence).toEqual([]);
  expect(first(restored.acceptance).verifier).toEqual(verifier);
  // Tasks land in the independent Task store, never the managed Memory root.
  expect(existsSync(join(targetMemoryRoot, 'working'))).toBe(false);
  expect(existsSync(taskPath(target.projectRoot, restoredId, targetTaskRoot))).toBe(true);
  // Closed history is archived beside the Task store.
  expect(
    existsSync(
      join(
        targetTaskRoot,
        '_archive',
        restored.updated.slice(0, 4),
        restored.updated.slice(5, 7),
        'closed-tasks',
        'closed-task.json',
      ),
    ),
  ).toBe(true);

  // The handoff link is re-captured through the schema 2 writer bound to the new Task.
  const db = openStorageDb(targetMemoryRoot, { readOnly: true });
  try {
    const handoff = db
      .prepare("SELECT memory_id FROM memory_documents WHERE type = 'handoff' LIMIT 1")
      .get() as { memory_id: string } | undefined;
    expect(handoff).toBeTruthy();
    if (!handoff) throw new Error('Expected restored handoff');
    const sourceRefs = db
      .prepare('SELECT source_ref FROM memory_sources WHERE memory_id = ?')
      .all(handoff.memory_id) as Array<{ source_ref: string }>;
    expect(sourceRefs.some((row) => row.source_ref === `task:${restoredId}`)).toBe(true);
  } finally {
    db.close();
  }
});

test('a combined schema 2 bundle restores Memory records and central Tasks together', () => {
  const source = centralProjectFixture();
  const seeded = seedStorageFinding(source.centralRuntime, source.projectRoot);
  seedActiveTask(source, 'combined-task');

  const bundleRoot = join(source.root, 'bundle');
  const manifest = exportProjectBackup({
    runtime: source.centralRuntime,
    projectRoot: source.projectRoot,
    output: bundleRoot,
  });
  const paths = manifest.resources.map((resource) => resource.path);
  expect(paths.some((path) => path.startsWith('records/'))).toBe(true);
  expect(paths).toContain('transfer/combined-task.json');
  const inspected = inspectProjectBackup(bundleRoot);
  expect(inspected.manifest.schemaVersion).toBe(2);

  const target = freshTarget(source.root);
  const proposal = planProjectBackupRestore({
    runtime: target.runtime,
    bundleRoot,
    projectRoot: target.projectRoot,
  });
  expect(proposal.kind).toBe('records');
  expect(
    proposal.resources.some((resource) => resource.path === 'transfer/combined-task.json'),
  ).toBe(true);
  const result = applyProjectBackupRestore({
    runtime: target.runtime,
    bundleRoot,
    projectRoot: target.projectRoot,
    proposalId: proposal.proposalId,
    io: capturedIo(),
  });
  expect(result.status).toBe('complete');
  expect(result.taskIds.length).toBe(1);

  const binding = readProjectBinding(target.runtime.stateRoot, target.projectRoot);
  if (!binding) throw new Error('Expected target project binding');
  const targetMemoryRoot = centralProjectMemoryRoot(target.runtime, binding.projectId);
  const targetTaskRoot = centralProjectTaskRoot(target.runtime, binding.projectId);
  // Memory record restored into the managed store.
  const db = openStorageDb(targetMemoryRoot, { readOnly: true });
  try {
    const row = db
      .prepare('SELECT content_digest FROM memory_documents WHERE memory_id = ? LIMIT 1')
      .get(seeded.memoryId) as { content_digest: string };
    expect(row.content_digest).toBe(seeded.contentDigest);
  } finally {
    db.close();
  }
  // Task restored into the independent central Task store.
  const restored = readTask(target.projectRoot, first(result.taskIds), targetTaskRoot).value;
  expect(first(restored.acceptance).status).toBe('pending');
  expect(existsSync(join(targetMemoryRoot, 'working'))).toBe(false);
});

test('re-applying the same work-state restore is idempotent and leaves the Task untouched', () => {
  const source = centralProjectFixture();
  seedActiveTask(source, 'idem-task');
  const bundleRoot = join(source.root, 'bundle');
  exportProjectBackup({
    runtime: source.centralRuntime,
    projectRoot: source.projectRoot,
    output: bundleRoot,
  });
  const target = freshTarget(source.root);
  const proposal = planProjectBackupRestore({
    runtime: target.runtime,
    bundleRoot,
    projectRoot: target.projectRoot,
  });
  const io = capturedIo();
  const firstApply = applyProjectBackupRestore({
    runtime: target.runtime,
    bundleRoot,
    projectRoot: target.projectRoot,
    proposalId: proposal.proposalId,
    io,
  });
  const binding = readProjectBinding(target.runtime.stateRoot, target.projectRoot);
  if (!binding) throw new Error('Expected target project binding');
  const targetTaskRoot = centralProjectTaskRoot(target.runtime, binding.projectId);
  const ledgerPath = taskPath(target.projectRoot, first(firstApply.taskIds), targetTaskRoot);
  expect(existsSync(ledgerPath)).toBe(true);
  const replan = planProjectBackupRestore({
    runtime: target.runtime,
    bundleRoot,
    projectRoot: target.projectRoot,
  });
  const second = applyProjectBackupRestore({
    runtime: target.runtime,
    bundleRoot,
    projectRoot: target.projectRoot,
    proposalId: replan.proposalId,
    io,
  });
  expect(second.status).toBe('complete');
  expect(existsSync(ledgerPath)).toBe(true);
});

test('a combined bundle replans after a completed restore without a journal identity error', () => {
  const source = centralProjectFixture();
  seedStorageFinding(source.centralRuntime, source.projectRoot);
  seedActiveTask(source, 'combined-replay-task');
  const bundleRoot = join(source.root, 'bundle');
  exportProjectBackup({
    runtime: source.centralRuntime,
    projectRoot: source.projectRoot,
    output: bundleRoot,
  });

  const target = freshTarget(source.root);
  const proposal = planProjectBackupRestore({
    runtime: target.runtime,
    bundleRoot,
    projectRoot: target.projectRoot,
  });
  expect(proposal.kind).toBe('records');
  const applied = applyProjectBackupRestore({
    runtime: target.runtime,
    bundleRoot,
    projectRoot: target.projectRoot,
    proposalId: proposal.proposalId,
    io: capturedIo(),
  });
  expect(applied.status).toBe('complete');

  // Replay planning queries the completed transfer with a Task-root proposal; the
  // journal must match on the Task root instead of comparing it with the Memory root.
  const replan = planProjectBackupRestore({
    runtime: target.runtime,
    bundleRoot,
    projectRoot: target.projectRoot,
  });
  const transfer = replan.resources.find(
    (resource) => resource.path === 'transfer/combined-replay-task.json',
  );
  expect(transfer?.action).toBe('already-present');
});
