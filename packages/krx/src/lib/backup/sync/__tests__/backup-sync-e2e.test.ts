import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { execa } from 'execa';
import { describe, expect, test } from 'vitest';
import { backupGitCommand as command } from '../../../../__tests__/helpers/backup-git.js';
import {
  bindSyncTarget,
  seedStorageFinding,
  syncFixture,
  updateStorageRecord,
} from '../../../../__tests__/helpers/backup-sync.js';
import { harnessRuntime } from '../../../../__tests__/helpers/harness.js';
import { centralProjectMemoryRoot } from '../../../memory/project/central-store.js';
import { readProjectBinding } from '../../../memory/project/project-registry-files.js';
import { readStorageBody } from '../../../memory/storage/check/storage-check.js';
import { openStorageDb } from '../../../memory/storage/storage-db.js';
import { exportProjectBackup } from '../../bundle/backup-export.js';
import { applyForget } from '../../forget/forget-apply.js';
import { planForget } from '../../forget/forget-plan.js';
import { runGitBackup } from '../../git/git-backup.js';
import { materializeGitBackup } from '../../git/git-backup-fetch.js';
import {
  applyProjectBackupRestore,
  planProjectBackupRestore,
} from '../../restore/backup-restore.js';
import { applyProjectBackupSync, planProjectBackupSync } from '../index.js';

interface CanonicalRecord {
  contentDigest: string;
  body: string;
  status: string;
}

/** Compare canonical records, never SQLite file bytes. */
function canonicalRecords(
  runtime: ReturnType<typeof harnessRuntime>,
  projectRoot: string,
): Map<string, CanonicalRecord> {
  const binding = readProjectBinding(runtime.stateRoot, projectRoot);
  if (!binding) throw new Error('Expected binding');
  const root = centralProjectMemoryRoot(runtime, binding.projectId);
  const db = openStorageDb(root, { readOnly: true });
  try {
    const rows = db
      .prepare(
        'SELECT memory_id, body_path, content_digest, status FROM memory_documents ORDER BY memory_id LIMIT 1000',
      )
      .all() as Array<{
      memory_id: string;
      body_path: string;
      content_digest: string;
      status: string;
    }>;
    const records = new Map<string, CanonicalRecord>();
    for (const row of rows) {
      records.set(row.memory_id, {
        contentDigest: row.content_digest,
        body: readStorageBody(root, row.body_path),
        status: row.status,
      });
    }
    return records;
  } finally {
    db.close();
  }
}

function enableDevice(
  runtime: ReturnType<typeof harnessRuntime>,
  projectRoot: string,
  remote: string,
) {
  command(runtime, ['backup', 'remote', 'set', remote, '--project', projectRoot, '--json']);
  const enabled = command(runtime, ['backup', 'enable', '--project', projectRoot, '--json']);
  return String(enabled.deviceId);
}

describe('dual-device end-to-end Git sync (T07-11)', () => {
  test('add/modify/A→B→A across two devices compares canonical records', async () => {
    const { root, runtime, sourceRoot } = syncFixture();
    const remote = join(root, 'shared.git');
    await execa('git', ['init', '--bare', remote]);
    const deviceA = enableDevice(runtime, sourceRoot, remote);
    const seeded = seedStorageFinding(runtime, sourceRoot, { title: 'Shared finding' });
    runGitBackup(runtime, sourceRoot);

    // Device B is a fresh device with its own state root and central store.
    const deviceBRoot = join(root, 'device-b');
    const runtimeB = harnessRuntime(deviceBRoot, {
      projectMemoryStore: join(deviceBRoot, 'store'),
    });
    const projectB = join(deviceBRoot, 'checkout');
    mkdirSync(projectB, { recursive: true });
    const bundleA = materializeGitBackup(runtimeB, { remoteUrl: remote, deviceId: deviceA });
    const restorePlan = planProjectBackupRestore({
      runtime: runtimeB,
      bundleRoot: bundleA.root,
      projectRoot: projectB,
    });
    applyProjectBackupRestore({
      runtime: runtimeB,
      bundleRoot: bundleA.root,
      projectRoot: projectB,
      proposalId: restorePlan.proposalId,
    });
    expect(canonicalRecords(runtimeB, projectB)).toEqual(canonicalRecords(runtime, sourceRoot));
    const deviceB = enableDevice(runtimeB, projectB, remote);

    // B modifies and publishes v2 (parent v1).
    const v2 = updateStorageRecord(
      runtimeB,
      projectB,
      seeded.memoryId,
      '# 结论\n\nVersion two from B.\n',
    );
    runGitBackup(runtimeB, projectB);
    // A fetches B's branch and fast-forwards (A→B→A).
    const bundleB = materializeGitBackup(runtime, { remoteUrl: remote, deviceId: deviceB });
    const syncPlan = planProjectBackupSync({
      runtime,
      bundleRoot: bundleB.root,
      projectRoot: sourceRoot,
    });
    expect(syncPlan.records[0]?.action).toBe('update-fast-forward');
    const result = applyProjectBackupSync({
      runtime,
      bundleRoot: bundleB.root,
      projectRoot: sourceRoot,
      proposalId: syncPlan.proposalId,
    });
    expect(result.status).toBe('complete');
    expect(canonicalRecords(runtime, sourceRoot).get(seeded.memoryId)?.contentDigest).toBe(
      v2.contentDigest,
    );
    expect(canonicalRecords(runtime, sourceRoot)).toEqual(canonicalRecords(runtimeB, projectB));
  });

  test('empty device receives a non-genesis v2 through explicit initial-adoption', async () => {
    const { root, runtime, sourceRoot } = syncFixture();
    const seeded = seedStorageFinding(runtime, sourceRoot);
    updateStorageRecord(runtime, sourceRoot, seeded.memoryId, '# 结论\n\nVersion two.\n');
    const bundleRoot = join(root, 'v2-bundle');
    exportProjectBackup({ runtime, projectRoot: sourceRoot, output: bundleRoot });
    const deviceBRoot = join(root, 'device-b');
    const runtimeB = harnessRuntime(deviceBRoot, {
      projectMemoryStore: join(deviceBRoot, 'store'),
    });
    const projectB = join(deviceBRoot, 'checkout');
    mkdirSync(projectB, { recursive: true });
    bindSyncTarget(runtimeB, projectB, bundleRoot);
    const plan = planProjectBackupSync({ runtime: runtimeB, bundleRoot, projectRoot: projectB });
    expect(plan.records[0]?.action).toBe('initial-adoption');
    expect(plan.records[0]?.parentDigest).toBeTruthy();
    const result = applyProjectBackupSync({
      runtime: runtimeB,
      bundleRoot,
      projectRoot: projectB,
      proposalId: plan.proposalId,
    });
    expect(result.status).toBe('complete');
    expect(result.adoptedKeys.length).toBe(1);
    expect(canonicalRecords(runtimeB, projectB)).toEqual(canonicalRecords(runtime, sourceRoot));
  });

  test('genesis replay with local modifications stays local-ahead', async () => {
    const { root, runtime, sourceRoot } = syncFixture();
    const seeded = seedStorageFinding(runtime, sourceRoot);
    const genesisBundle = join(root, 'genesis');
    exportProjectBackup({ runtime, projectRoot: sourceRoot, output: genesisBundle });
    const deviceBRoot = join(root, 'device-b');
    const runtimeB = harnessRuntime(deviceBRoot, {
      projectMemoryStore: join(deviceBRoot, 'store'),
    });
    const projectB = join(deviceBRoot, 'checkout');
    mkdirSync(projectB, { recursive: true });
    bindSyncTarget(runtimeB, projectB, genesisBundle);
    const plan = planProjectBackupSync({
      runtime: runtimeB,
      bundleRoot: genesisBundle,
      projectRoot: projectB,
    });
    applyProjectBackupSync({
      runtime: runtimeB,
      bundleRoot: genesisBundle,
      projectRoot: projectB,
      proposalId: plan.proposalId,
    });
    // B modifies locally; the genesis bundle is replayed unchanged.
    updateStorageRecord(runtimeB, projectB, seeded.memoryId, '# 结论\n\nB local ahead.\n');
    const replay = planProjectBackupSync({
      runtime: runtimeB,
      bundleRoot: genesisBundle,
      projectRoot: projectB,
    });
    expect(replay.records[0]?.action).toBe('local-ahead');
    const result = applyProjectBackupSync({
      runtime: runtimeB,
      bundleRoot: genesisBundle,
      projectRoot: projectB,
      proposalId: replay.proposalId,
    });
    expect(result.localAheadKeys.length).toBe(1);
    expect(canonicalRecords(runtimeB, projectB).get(seeded.memoryId)?.body).toContain(
      'B local ahead',
    );
  });

  test('offline divergence produces both-changed and never merges silently', async () => {
    const { root, runtime, sourceRoot } = syncFixture();
    const seeded = seedStorageFinding(runtime, sourceRoot);
    const bundleRoot = join(root, 'base');
    exportProjectBackup({ runtime, projectRoot: sourceRoot, output: bundleRoot });
    const deviceBRoot = join(root, 'device-b');
    const runtimeB = harnessRuntime(deviceBRoot, {
      projectMemoryStore: join(deviceBRoot, 'store'),
    });
    const projectB = join(deviceBRoot, 'checkout');
    mkdirSync(projectB, { recursive: true });
    bindSyncTarget(runtimeB, projectB, bundleRoot);
    const plan = planProjectBackupSync({ runtime: runtimeB, bundleRoot, projectRoot: projectB });
    applyProjectBackupSync({
      runtime: runtimeB,
      bundleRoot,
      projectRoot: projectB,
      proposalId: plan.proposalId,
    });
    // Both devices diverge offline from the same base.
    updateStorageRecord(runtime, sourceRoot, seeded.memoryId, '# 结论\n\nA offline.\n');
    updateStorageRecord(runtimeB, projectB, seeded.memoryId, '# 结论\n\nB offline.\n');
    const bundleA2 = join(root, 'a2');
    exportProjectBackup({ runtime, projectRoot: sourceRoot, output: bundleA2 });
    const replan = planProjectBackupSync({
      runtime: runtimeB,
      bundleRoot: bundleA2,
      projectRoot: projectB,
    });
    expect(replan.conflicts.some((conflict) => conflict.reasonCode === 'both-changed')).toBe(true);
    expect(() =>
      applyProjectBackupSync({
        runtime: runtimeB,
        bundleRoot: bundleA2,
        projectRoot: projectB,
        proposalId: replan.proposalId,
      }),
    ).toThrow(/both-changed/);
    expect(canonicalRecords(runtimeB, projectB).get(seeded.memoryId)?.body).toContain('B offline');
  });

  test('workspace rebinding resolves the same project base and records', async () => {
    const { root, runtime, sourceRoot } = syncFixture();
    const seeded = seedStorageFinding(runtime, sourceRoot);
    const bundleRoot = join(root, 'bundle');
    exportProjectBackup({ runtime, projectRoot: sourceRoot, output: bundleRoot });
    const deviceBRoot = join(root, 'device-b');
    const runtimeB = harnessRuntime(deviceBRoot, {
      projectMemoryStore: join(deviceBRoot, 'store'),
    });
    const projectB = join(deviceBRoot, 'checkout');
    mkdirSync(projectB, { recursive: true });
    bindSyncTarget(runtimeB, projectB, bundleRoot);
    const plan = planProjectBackupSync({ runtime: runtimeB, bundleRoot, projectRoot: projectB });
    applyProjectBackupSync({
      runtime: runtimeB,
      bundleRoot,
      projectRoot: projectB,
      proposalId: plan.proposalId,
    });
    // Rebind a new checkout/workspace to the same project identity.
    const projectB2 = join(deviceBRoot, 'checkout-rebound');
    mkdirSync(projectB2, { recursive: true });
    const rebound = planProjectBackupRestore({
      runtime: runtimeB,
      bundleRoot,
      projectRoot: projectB2,
    });
    expect(rebound.records.every((record) => record.action === 'already-present')).toBe(true);
    const result = applyProjectBackupRestore({
      runtime: runtimeB,
      bundleRoot,
      projectRoot: projectB2,
      proposalId: rebound.proposalId,
    });
    expect(result.status).toBe('complete');
    expect(canonicalRecords(runtimeB, projectB2)).toEqual(canonicalRecords(runtimeB, projectB));
    void seeded;
  });

  test('forget on one device tombstones the identity against a later sync', async () => {
    const { root, runtime, sourceRoot } = syncFixture();
    const seeded = seedStorageFinding(runtime, sourceRoot);
    const bundleRoot = join(root, 'bundle');
    exportProjectBackup({ runtime, projectRoot: sourceRoot, output: bundleRoot });
    const deviceBRoot = join(root, 'device-b');
    const runtimeB = harnessRuntime(deviceBRoot, {
      projectMemoryStore: join(deviceBRoot, 'store'),
    });
    const projectB = join(deviceBRoot, 'checkout');
    mkdirSync(projectB, { recursive: true });
    bindSyncTarget(runtimeB, projectB, bundleRoot);
    const plan = planProjectBackupSync({ runtime: runtimeB, bundleRoot, projectRoot: projectB });
    applyProjectBackupSync({
      runtime: runtimeB,
      bundleRoot,
      projectRoot: projectB,
      proposalId: plan.proposalId,
    });
    const forgetPlan = planForget(runtimeB, projectB, { memoryIds: [seeded.memoryId] });
    applyForget({
      runtime: runtimeB,
      projectRoot: projectB,
      request: { memoryIds: [seeded.memoryId] },
      proposalId: forgetPlan.proposalId,
    });
    expect(canonicalRecords(runtimeB, projectB).size).toBe(0);
    const replan = planProjectBackupSync({ runtime: runtimeB, bundleRoot, projectRoot: projectB });
    expect(replan.conflicts.some((conflict) => conflict.reasonCode === 'deletion-conflict')).toBe(
      true,
    );
  });
});
