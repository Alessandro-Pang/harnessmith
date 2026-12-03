import assert from 'node:assert/strict';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, test } from 'vitest';
import {
  bindSyncTarget,
  bundleFromStorage,
  recordPairResources,
  seedStorageFinding,
  syncFixture,
  writeSyncBundle,
} from '../../../__tests__/helpers/backup-sync.js';
import { centralProjectFixture } from '../../../__tests__/helpers/central-project-memory.js';
import {
  capturedIo,
  harnessRuntime,
  sourceHarnessRoot,
} from '../../../__tests__/helpers/harness.js';
import { storageFixture, testDocument } from '../../../__tests__/helpers/memory-storage.js';
import { initTask } from '../../../commands/task/task.js';
import { backupRegistryRoot } from '../../memory/project/project-registry-files.js';
import { canonicalJsonFile } from '../../memory/storage/canonical-json.js';
import { recoverStorageOperation } from '../../memory/storage/recovery/storage-recover.js';
import {
  initializeProjectStorage,
  withStorageTransaction,
} from '../../memory/storage/storage-transaction.js';
import { readStorageOperation } from '../../memory/storage/write/write-journal.js';
import {
  type FaultInjector,
  writeValidatedDocument,
} from '../../memory/storage/write/write-validated.js';
import { initializeTaskStoreSkeleton } from '../../project/task-store-skeleton.js';
import { exportProjectBackup } from '../bundle/backup-export.js';
import { applyForget } from '../forget/forget-apply.js';
import { planForget } from '../forget/forget-plan.js';
import { emptyArtifacts, enumerateLocalCopies } from '../forget/forget-plan-artifacts.js';
import { applyWorkStateRestore } from '../restore/restore-apply-work-state.js';
import { readRestoreLocalState } from '../restore/restore-local-state.js';
import { planProjectBackupRestoreDetailed } from '../restore/restore-plan.js';
import { applyProjectBackupSync, planProjectBackupSync } from '../sync/index.js';
import { syncStateRoot } from '../sync/sync-paths.js';
import { armSyncTestFault, clearSyncTestFaults } from '../sync/sync-test-faults.js';

function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'krx-forget-restore-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function failAt(point: string): FaultInjector {
  return {
    inject(current) {
      if (current === point) throw new Error(`simulated failure at ${point}`);
    },
  };
}

test('forget apply names conflicts and replays a real pending crash journal', () => {
  const { runtime, sourceRoot } = syncFixture();
  const seeded = seedStorageFinding(runtime, sourceRoot);
  const second = seedStorageFinding(runtime, sourceRoot, { title: 'Second forget target' });

  // Conflicting plan: the target does not exist.
  const missing = planForget(runtime, sourceRoot, {
    memoryIds: ['mem_ffffffffffffffffffffffffffffffff'],
  });
  assert.throws(
    () =>
      applyForget({
        runtime,
        projectRoot: sourceRoot,
        request: { memoryIds: ['mem_ffffffffffffffffffffffffffffffff'] },
        proposalId: missing.proposalId,
      }),
    /Forget has conflicts: .*target-not-found/,
  );

  // A real crash after the first target leaves genuine pending bytes: full
  // authorized targets plus per-target progress, never a hand-patched journal.
  const request = { memoryIds: [seeded.memoryId, second.memoryId] };
  const plan = planForget(runtime, sourceRoot, request);
  armSyncTestFault('forget-target-committed', { times: 1 });
  try {
    assert.throws(
      () => applyForget({ runtime, projectRoot: sourceRoot, request, proposalId: plan.proposalId }),
      /Injected sync fault/,
    );
  } finally {
    clearSyncTestFaults();
  }
  const journalPath = join(
    backupRegistryRoot(runtime.stateRoot),
    'forget',
    `${plan.proposalId.slice('sha256:'.length)}.json`,
  );
  const pending = JSON.parse(readFileSync(journalPath, 'utf8')) as {
    status: string;
    forgottenKeys: string[];
    targets: unknown[];
  };
  assert.equal(pending.status, 'pending');
  assert.equal(pending.forgottenKeys.length, 1);
  assert.equal(pending.targets.length, 2);

  // Replay finishes the remaining authorized cleanup and commits.
  const replay = applyForget({
    runtime,
    projectRoot: sourceRoot,
    request,
    proposalId: plan.proposalId,
  });
  assert.equal(replay.status, 'complete');
  assert.equal(replay.forgottenKeys.length, 2);

  // The local state read now exposes both tombstone identities.
  withStorageTransaction(runtime, sourceRoot, ({ db, scope }) => {
    const local = readRestoreLocalState(db, 'project', scope.projectId, {
      records: [
        { namespace: seeded.namespace, memoryId: seeded.memoryId },
        { namespace: second.namespace, memoryId: second.memoryId },
      ],
      profileKeys: [],
    });
    assert.ok(local.controls.has(`record:${seeded.namespace}:${seeded.memoryId}`));
    assert.ok(local.controls.has(`record:${second.namespace}:${second.memoryId}`));
  });
});

test('a hand-patched pending journal without authorized targets is rejected', () => {
  const { runtime, sourceRoot } = syncFixture();
  const seeded = seedStorageFinding(runtime, sourceRoot);
  const plan = planForget(runtime, sourceRoot, { memoryIds: [seeded.memoryId] });
  const journalPath = join(
    backupRegistryRoot(runtime.stateRoot),
    'forget',
    `${plan.proposalId.slice('sha256:'.length)}.json`,
  );
  mkdirSync(join(journalPath, '..'), { recursive: true });
  // Legacy/tampered shape: no normalized request/targets authorization.
  writeFileSync(
    journalPath,
    canonicalJsonFile({
      schemaVersion: 2,
      proposalId: plan.proposalId,
      status: 'pending',
      forgottenKeys: [`record:${seeded.namespace}:${seeded.memoryId}`],
      updatedAt: new Date().toISOString(),
    }),
  );
  // A new local copy changes the plan identity while the target still exists.
  const staging = join(syncStateRoot(runtime.stateRoot), 'staging', 'proposal-x');
  mkdirSync(staging, { recursive: true });
  writeFileSync(
    join(staging, 'proposal.json'),
    canonicalJsonFile({
      records: [{ key: `record:${seeded.namespace}:${seeded.memoryId}` }],
    }),
  );
  assert.throws(
    () =>
      applyForget({
        runtime,
        projectRoot: sourceRoot,
        request: { memoryIds: [seeded.memoryId] },
        proposalId: plan.proposalId,
      }),
    /Forget journal identity is invalid/,
  );
  // The target is never deleted from an unauthorized journal.
  withStorageTransaction(runtime, sourceRoot, ({ db }) => {
    const row = db
      .prepare('SELECT COUNT(*) AS total FROM memory_documents WHERE memory_id = ?')
      .get(seeded.memoryId) as { total: number };
    assert.equal(row.total, 1);
  });
});

test('local copy enumeration discloses staging, restore journals and fetch caches', () => {
  const root = tempRoot();
  const runtime = harnessRuntime(root);
  const key = 'record:global:mem_0123456789abcdef0123456789abcdef';
  const staging = join(syncStateRoot(runtime.stateRoot), 'staging');
  mkdirSync(join(staging, 'with-target'), { recursive: true });
  writeFileSync(
    join(staging, 'with-target', 'proposal.json'),
    canonicalJsonFile({ records: [{ key }] }),
  );
  mkdirSync(join(staging, 'without-target'), { recursive: true });
  writeFileSync(
    join(staging, 'without-target', 'proposal.json'),
    canonicalJsonFile({ records: [{ key: 'other' }] }),
  );
  mkdirSync(join(staging, 'unreadable'), { recursive: true });
  writeFileSync(join(staging, 'unreadable', 'proposal.json'), '{broken');
  mkdirSync(join(staging, 'no-proposal'), { recursive: true });

  const restores = join(backupRegistryRoot(runtime.stateRoot), 'restores');
  mkdirSync(restores, { recursive: true });
  writeFileSync(join(restores, 'journal.json'), canonicalJsonFile({ appliedKeys: [key] }));
  writeFileSync(join(restores, 'broken.json'), '{broken');
  writeFileSync(join(restores, 'ignored.txt'), 'not json');

  const fetches = join(backupRegistryRoot(runtime.stateRoot), 'fetches');
  mkdirSync(join(fetches, 'cache-entry'), { recursive: true });
  mkdirSync(join(fetches, '.hidden'), { recursive: true });
  // A real cache entry carries the target identity; an empty directory cannot
  // prove zero residue and is disclosed as unreadable.
  const cacheHex = 'a'.repeat(64);
  writeSyncBundle(
    join(fetches, cacheHex),
    recordPairResources('global', 'mem_0123456789abcdef0123456789abcdef'),
    { scope: 'global' },
  );

  const artifacts = emptyArtifacts();
  enumerateLocalCopies(runtime, new Set([key]), artifacts);
  assert.ok(artifacts.bundles.includes('sync-staging:with-target'));
  assert.ok(!artifacts.bundles.includes('sync-staging:without-target'));
  assert.ok(artifacts.bundles.includes('sync-staging:unreadable (unreadable)'));
  assert.ok(artifacts.bundles.includes(`git-fetch-cache:${cacheHex}`));
  assert.ok(artifacts.bundles.includes('git-fetch-cache:cache-entry (unreadable)'));
  assert.ok(!artifacts.bundles.some((entry) => entry.includes('.hidden')));
  assert.equal(artifacts.restoreJournals.length, 2);
  assert.ok(artifacts.restoreJournals.some((entry) => entry.endsWith('journal.json')));
  assert.ok(artifacts.restoreJournals.some((entry) => entry.endsWith('broken.json (unreadable)')));
});

test('work-state restore applies, replays completed journals and names conflicts', () => {
  const source = centralProjectFixture();
  writeFileSync(join(source.projectRoot, 'verification.txt'), 'scope\n');
  initTask(
    source.centralRuntime,
    {
      project: source.projectRoot,
      id: 'source-task',
      objective: 'Objective for source-task',
      acceptance: ['Done'],
      nextAction: 'Continue the work',
    },
    capturedIo(),
  );
  const bundleRoot = join(source.root, 'bundle');
  exportProjectBackup({
    runtime: source.centralRuntime,
    projectRoot: source.projectRoot,
    output: bundleRoot,
  });

  const targetRuntime = harnessRuntime(join(source.root, 'restore-device'), {
    projectMemoryStore: join(source.root, 'restore-store'),
  });
  const targetRoot = join(source.root, 'fresh-device');
  mkdirSync(targetRoot, { recursive: true });
  const detailed = planProjectBackupRestoreDetailed({
    runtime: targetRuntime,
    bundleRoot,
    projectRoot: targetRoot,
  });
  const result = applyWorkStateRestore(
    targetRuntime,
    bundleRoot,
    targetRoot,
    detailed.proposal.proposalId,
    capturedIo(),
  );
  assert.equal(result.status, 'complete');
  assert.equal(result.taskIds.length, 1);
  assert.match(result.taskIds[0] ?? '', /^transfer-/);

  // Replay: every resource is already present, the completed journal finalises.
  const replay = applyWorkStateRestore(
    targetRuntime,
    bundleRoot,
    targetRoot,
    detailed.proposal.proposalId,
    capturedIo(),
  );
  assert.equal(replay.status, 'complete');
  assert.ok(replay.alreadyPresentPaths.length > 0);

  // A foreign binding is rejected before any work-state write.
  const conflictRuntime = harnessRuntime(join(source.root, 'conflict-device'), {
    projectMemoryStore: join(source.root, 'conflict-store'),
  });
  const conflictRoot = join(source.root, 'conflict-checkout');
  mkdirSync(conflictRoot, { recursive: true });
  initializeProjectStorage(conflictRuntime, conflictRoot);
  const conflictPlan = planProjectBackupRestoreDetailed({
    runtime: conflictRuntime,
    bundleRoot,
    projectRoot: conflictRoot,
  });
  assert.throws(
    () =>
      applyWorkStateRestore(
        conflictRuntime,
        bundleRoot,
        conflictRoot,
        conflictPlan.proposal.proposalId,
        capturedIo(),
      ),
    /already bound/,
  );

  // A tombstoned identity is a named restore conflict, never a silent revival.
  const {
    runtime: delRuntime,
    sourceRoot: delSource,
    targetRoot: delTarget,
    root: delRoot,
  } = syncFixture();
  const delSeeded = seedStorageFinding(delRuntime, delSource);
  const delBundle = join(delRoot, 'bundle');
  bundleFromStorage(delRuntime, delSource, delBundle);
  const delTargetRuntime = harnessRuntime(join(delRoot, 'del-device'), {
    projectMemoryStore: join(delRoot, 'del-store'),
  });
  bindSyncTarget(delTargetRuntime, delTarget, delBundle);
  const delSync = planProjectBackupSync({
    runtime: delTargetRuntime,
    bundleRoot: delBundle,
    projectRoot: delTarget,
  });
  applyProjectBackupSync({
    runtime: delTargetRuntime,
    bundleRoot: delBundle,
    projectRoot: delTarget,
    proposalId: delSync.proposalId,
  });
  const delPlan = planForget(delTargetRuntime, delTarget, { memoryIds: [delSeeded.memoryId] });
  applyForget({
    runtime: delTargetRuntime,
    projectRoot: delTarget,
    request: { memoryIds: [delSeeded.memoryId] },
    proposalId: delPlan.proposalId,
  });
  const delRestorePlan = planProjectBackupRestoreDetailed({
    runtime: delTargetRuntime,
    bundleRoot: delBundle,
    projectRoot: delTarget,
  });
  assert.throws(
    () =>
      applyWorkStateRestore(
        delTargetRuntime,
        delBundle,
        delTarget,
        delRestorePlan.proposal.proposalId,
        capturedIo(),
      ),
    /Restore has conflicts: .*deletion-conflict/,
  );
});

test('task store initialization restores written files when a later step fails', () => {
  const root = tempRoot();
  const runtime = harnessRuntime(root);
  const projectRoot = join(root, 'project');
  mkdirSync(projectRoot, { recursive: true });
  const taskRoot = join(root, 'tasks');

  // A harness without the core template fails after README was written.
  const partialHarness = join(root, 'partial-harness');
  const templates = join(partialHarness, 'assets', 'templates', 'project-agent-docs');
  mkdirSync(templates, { recursive: true });
  copyFileSync(
    join(sourceHarnessRoot, 'assets', 'templates', 'project-agent-docs', 'README.md'),
    join(templates, 'README.md'),
  );
  const partialRuntime = harnessRuntime(root, { harnessRoot: partialHarness });
  assert.throws(
    () => initializeTaskStoreSkeleton(partialRuntime, projectRoot, taskRoot),
    /template|core/i,
  );
  assert.equal(existsSync(join(taskRoot, 'README.md')), false);

  // A healthy skeleton initializes and its rollback removes only pristine files.
  const healthy = initializeTaskStoreSkeleton(runtime, projectRoot, join(root, 'healthy-tasks'));
  assert.ok(healthy.created.length >= 2);
  const errors: string[] = [];
  healthy.rollback(errors);
  assert.deepEqual(errors, []);
});

test('rolled-back storage operations recover to a terminal state or stay blocked', () => {
  const fixture = storageFixture();
  const input = testDocument(fixture.namespace);
  const outcome = withStorageTransaction(
    fixture.runtime,
    fixture.projectRoot,
    ({ root, db, now }) =>
      writeValidatedDocument(root, db, input, { now, fault: failAt('before-rename') }),
  );
  assert.equal(outcome.status, 'rolled-back');
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db, now }) => {
    const recovered = recoverStorageOperation(root, db, outcome.operationId, now);
    assert.equal(recovered.status, 'unchanged');
    assert.equal(recovered.reasonCode, 'already-terminal');
    assert.equal(recovered.phase, 'rolled-back');
  });

  // A manually re-opened journal whose body matches the attempted digest stays blocked.
  const committedInput = testDocument(fixture.namespace, { title: 'Committed' });
  const committed = withStorageTransaction(
    fixture.runtime,
    fixture.projectRoot,
    ({ root, db, now }) => writeValidatedDocument(root, db, committedInput, { now }),
  );
  assert.equal(committed.status, 'committed');
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db, now }) => {
    db.prepare("UPDATE storage_operations SET phase = 'rolled-back' WHERE operation_id = ?").run(
      committed.operationId,
    );
    const blocked = recoverStorageOperation(root, db, committed.operationId, now);
    assert.equal(blocked.status, 'blocked');
    assert.equal(blocked.reasonCode, 'identity-drift');
  });

  // An unreadable body also stays blocked instead of guessing.
  const unreadableInput = testDocument(fixture.namespace, { title: 'Unreadable' });
  const unreadable = withStorageTransaction(
    fixture.runtime,
    fixture.projectRoot,
    ({ root, db, now }) => writeValidatedDocument(root, db, unreadableInput, { now }),
  );
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db, now }) => {
    db.prepare("UPDATE storage_operations SET phase = 'rolled-back' WHERE operation_id = ?").run(
      unreadable.operationId,
    );
    const operation = readStorageOperation(db, unreadable.operationId);
    assert.ok(operation);
    chmodSync(join(fixture.memoryRoot, operation.body_path), 0o644);
    const blocked = recoverStorageOperation(root, db, unreadable.operationId, now);
    assert.equal(blocked.status, 'blocked');
    chmodSync(join(fixture.memoryRoot, operation.body_path), 0o600);
  });
});
