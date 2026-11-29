import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { applyForget } from '../lib/backup/forget/forget-apply.js';
import { planForget } from '../lib/backup/forget/forget-plan.js';
import { applyProjectBackupSync, planProjectBackupSync } from '../lib/backup/sync/index.js';
import { readSyncBase, withAppliedBase, writeSyncBase } from '../lib/backup/sync/sync-base.js';
import { readDeletionControl } from '../lib/backup/sync/sync-controls.js';
import { reconcileProfileEntry } from '../lib/memory/profile/profile-store.js';
import { centralProjectMemoryRoot } from '../lib/memory/project/central-store.js';
import { openStorageDb } from '../lib/memory/storage/storage-db.js';
import { withStorageTransaction } from '../lib/memory/storage/storage-transaction.js';
import {
  bindSyncTarget,
  bundleFromStorage,
  seedStorageFinding,
  syncFixture,
} from './helpers/backup-sync.js';
import { globalStorageFixture } from './helpers/memory-storage.js';

function countRows(memoryRoot: string, table: string): number {
  const db = openStorageDb(memoryRoot, { readOnly: true });
  try {
    return (db.prepare(`SELECT COUNT(*) AS total FROM ${table}`).get() as { total: number }).total;
  } finally {
    db.close();
  }
}

describe('forget plan/apply (T07-02/03)', () => {
  test('plan is read-only and enumerates artifacts plus unerasable copies', () => {
    const { runtime, sourceRoot, root } = syncFixture();
    const seeded = seedStorageFinding(runtime, sourceRoot);
    const bundleRoot = join(root, 'bundle');
    bundleFromStorage(runtime, sourceRoot, bundleRoot);
    const memoryRoot = centralProjectMemoryRoot(runtime, seeded.namespace.slice('project:'.length));
    const plan = planForget(runtime, sourceRoot, { memoryIds: [seeded.memoryId] });
    expect(plan.schemaVersion).toBe(2);
    expect(plan.targets[0]?.found).toBe(true);
    expect(plan.artifacts.dbRows).toContain(`memory_documents:${seeded.memoryId}`);
    expect(plan.artifacts.bodies).toContain(seeded.bodyPath);
    expect(plan.unerasable.length).toBeGreaterThan(0);
    expect(plan.conflicts).toEqual([]);
    // Read-only: the record still exists after planning.
    expect(countRows(memoryRoot, 'memory_documents')).toBe(1);
  });

  test('apply scrubs through writeValidated, removes the row and keeps an authorized tombstone', () => {
    const { runtime, sourceRoot } = syncFixture();
    const seeded = seedStorageFinding(runtime, sourceRoot);
    const memoryRoot = centralProjectMemoryRoot(runtime, seeded.namespace.slice('project:'.length));
    // Give the device a trusted applied base entry for the record.
    const base = readSyncBase(
      runtime.stateRoot,
      'project',
      seeded.namespace.slice('project:'.length),
    );
    writeSyncBase(
      runtime.stateRoot,
      withAppliedBase(base, 'project', sourceRoot, seeded.namespace.slice('project:'.length), {
        bundleId: 'backup_00000000-0000-0000-0000-000000000000',
        sourceDigest: `sha256:${'a'.repeat(64)}`,
        bundleDigest: `sha256:${'b'.repeat(64)}`,
        appliedAt: new Date().toISOString(),
        entries: {
          [`record:${seeded.namespace}:${seeded.memoryId}`]: {
            key: `record:${seeded.namespace}:${seeded.memoryId}`,
            kind: 'record',
            memoryId: seeded.memoryId,
            profileKey: null,
            namespace: seeded.namespace,
            typedIdentity: { type: 'finding', kind: 'distilled' },
            contentDigest: seeded.contentDigest,
            parentContentDigest: null,
            resourcePath: `records/${seeded.bodyPath.split('/')[1]}/${seeded.memoryId}.json`,
          },
        },
      }),
    );
    const plan = planForget(runtime, sourceRoot, { memoryIds: [seeded.memoryId] });
    expect(plan.artifacts.syncBaseEntries).toContain(
      `applied:record:${seeded.namespace}:${seeded.memoryId}`,
    );
    const result = applyForget({
      runtime,
      projectRoot: sourceRoot,
      request: { memoryIds: [seeded.memoryId] },
      proposalId: plan.proposalId,
    });
    expect(result.status).toBe('complete');
    expect(result.tombstones).toBe(1);
    expect(countRows(memoryRoot, 'memory_documents')).toBe(0);
    const db = openStorageDb(memoryRoot, { readOnly: true });
    try {
      const control = readDeletionControl(db, seeded.namespace, seeded.memoryId);
      expect(control?.content_digest).toBe(seeded.contentDigest);
      expect(control?.proposal_id).toBe(plan.proposalId);
      expect(countRows(memoryRoot, 'core_entries')).toBe(0);
    } finally {
      db.close();
    }
    const baseAfter = readSyncBase(
      runtime.stateRoot,
      'project',
      seeded.namespace.slice('project:'.length),
    );
    expect(
      baseAfter?.applied?.entries[`record:${seeded.namespace}:${seeded.memoryId}`],
    ).toBeUndefined();
  });

  test('forget apply requires the exact proposal and rejects unknown targets', () => {
    const { runtime, sourceRoot } = syncFixture();
    const seeded = seedStorageFinding(runtime, sourceRoot);
    planForget(runtime, sourceRoot, { memoryIds: [seeded.memoryId] });
    expect(() =>
      applyForget({
        runtime,
        projectRoot: sourceRoot,
        request: { memoryIds: [seeded.memoryId] },
        proposalId: `sha256:${'f'.repeat(64)}`,
      }),
    ).toThrow(/stale|changed|no longer applicable/);
    const missing = planForget(runtime, sourceRoot, {
      memoryIds: ['mem_ffffffffffffffffffffffffffffffff'],
    });
    expect(missing.conflicts.some((conflict) => conflict.reasonCode === 'target-not-found')).toBe(
      true,
    );
  });

  test('a forgotten identity cannot be resurrected by a later sync', () => {
    const { runtime, targetRuntime, sourceRoot, targetRoot, root } = syncFixture();
    const seeded = seedStorageFinding(runtime, sourceRoot);
    const bundleRoot = join(root, 'bundle');
    bundleFromStorage(runtime, sourceRoot, bundleRoot);
    bindSyncTarget(targetRuntime, targetRoot, bundleRoot);
    const proposal = planProjectBackupSync({
      runtime: targetRuntime,
      bundleRoot,
      projectRoot: targetRoot,
    });
    applyProjectBackupSync({
      runtime: targetRuntime,
      bundleRoot,
      projectRoot: targetRoot,
      proposalId: proposal.proposalId,
    });
    const plan = planForget(targetRuntime, targetRoot, { memoryIds: [seeded.memoryId] });
    applyForget({
      runtime: targetRuntime,
      projectRoot: targetRoot,
      request: { memoryIds: [seeded.memoryId] },
      proposalId: plan.proposalId,
    });
    // The same bundle now conflicts: the tombstone blocks re-creation.
    const replan = planProjectBackupSync({
      runtime: targetRuntime,
      bundleRoot,
      projectRoot: targetRoot,
    });
    expect(replan.conflicts.some((conflict) => conflict.reasonCode === 'deletion-conflict')).toBe(
      true,
    );
    expect(() =>
      applyProjectBackupSync({
        runtime: targetRuntime,
        bundleRoot,
        projectRoot: targetRoot,
        proposalId: replan.proposalId,
      }),
    ).toThrow(/deletion-conflict/);
  });

  test('global profile forget removes the entry and rebuilds core', () => {
    const { runtime, globalRoot } = globalStorageFixture();
    withStorageTransaction(runtime, 'global', ({ db, now }) => {
      const result = reconcileProfileEntry(
        db,
        {
          key: 'communication.language',
          value: 'Always answer in Chinese',
          evidence: 'explicit',
          confidence: 'high',
          sourceRef: 'test:forget',
        },
        now,
      );
      if (result.action === 'blocked') throw new Error('Profile seed blocked');
    });
    const plan = planForget(runtime, undefined, { profileKeys: ['communication.language'] });
    expect(plan.targets[0]?.found).toBe(true);
    const result = applyForget({
      runtime,
      request: { profileKeys: ['communication.language'] },
      proposalId: plan.proposalId,
    });
    expect(result.status).toBe('complete');
    expect(countRows(globalRoot, 'profile_entries')).toBe(0);
  });
});
