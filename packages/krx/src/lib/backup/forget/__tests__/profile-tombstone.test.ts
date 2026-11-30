import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { writeSyncBundle } from '../../../../__tests__/helpers/backup-sync.js';
import { harnessRuntime } from '../../../../__tests__/helpers/harness.js';
import { globalStorageFixture } from '../../../../__tests__/helpers/memory-storage.js';
import { reconcileProfileEntry } from '../../../memory/profile/profile-store.js';
import { canonicalJsonFile } from '../../../memory/storage/canonical-json.js';
import { openStorageDb } from '../../../memory/storage/storage-db.js';
import { withStorageTransaction } from '../../../memory/storage/storage-transaction.js';
import { type DeletionControlsFile, deletionControlDigest } from '../../bundle/backup-contract.js';
import { exportGlobalBackup } from '../../bundle/backup-export.js';
import { applyGlobalBackupSync, planGlobalBackupSync } from '../../sync/index.js';
import { readDeletionControl } from '../../sync/sync-controls.js';
import { applyForget } from '../forget-apply.js';
import { planForget } from '../forget-plan.js';

/**
 * WP7 review item 6: forgetting a profile entry must keep an authorized
 * non-body tombstone keyed by the stable profile key. The tombstone travels
 * in every global bundle, ingests idempotently, conflicts with resurrection
 * from an old bundle, and never stores the profile value itself.
 */
function seedProfile(runtime: ReturnType<typeof globalStorageFixture>['runtime']): string {
  let digest = '';
  withStorageTransaction(runtime, 'global', ({ db, now }) => {
    const result = reconcileProfileEntry(
      db,
      {
        key: 'communication.language',
        value: 'Always answer in Chinese',
        evidence: 'explicit',
        confidence: 'high',
        sourceRef: 'test:profile-tombstone',
      },
      now,
    );
    if (result.action === 'blocked' || result.action === 'conflict') {
      throw new Error('Profile seed failed');
    }
    digest = result.entry.content_digest;
  });
  return digest;
}

function profileRowCount(runtime: ReturnType<typeof globalStorageFixture>['runtime']): number {
  const db = openStorageDb(runtime.memoryHome, { readOnly: true });
  try {
    return (db.prepare('SELECT COUNT(*) AS total FROM profile_entries').get() as { total: number })
      .total;
  } finally {
    db.close();
  }
}

describe('profile deletion tombstones', () => {
  test('forget keeps a non-body tombstone and an old bundle cannot resurrect the profile', () => {
    const { runtime: source, root } = globalStorageFixture();
    const digest = seedProfile(source);
    const bundle1 = join(root, 'bundle-with-profile');
    exportGlobalBackup({ runtime: source, output: bundle1, includeProfile: true });

    const target = harnessRuntime(join(root, 'device-b'));
    const first = planGlobalBackupSync({ runtime: target, bundleRoot: bundle1 });
    expect(first.conflicts).toEqual([]);
    applyGlobalBackupSync({ runtime: target, bundleRoot: bundle1, proposalId: first.proposalId });
    expect(profileRowCount(target)).toBe(1);

    const plan = planForget(target, undefined, { profileKeys: ['communication.language'] });
    expect(plan.conflicts).toEqual([]);
    const result = applyForget({
      runtime: target,
      request: { profileKeys: ['communication.language'] },
      proposalId: plan.proposalId,
    });
    expect(result.status).toBe('complete');
    expect(result.tombstones).toBe(1);
    expect(profileRowCount(target)).toBe(0);

    // The tombstone is non-body: keyed by the stable profile key, carrying the
    // deleted digest and authorization, never the profile value.
    const db = openStorageDb(target.memoryHome, { readOnly: true });
    try {
      const control = readDeletionControl(db, 'global', 'communication.language');
      expect(control?.content_digest).toBe(digest);
      expect(control?.proposal_id).toBe(plan.proposalId);
      expect(JSON.stringify(control)).not.toContain('Always answer in Chinese');
    } finally {
      db.close();
    }

    // The old bundle must conflict, never re-create the forgotten profile.
    const replan = planGlobalBackupSync({ runtime: target, bundleRoot: bundle1 });
    expect(replan.conflicts.some((conflict) => conflict.reasonCode === 'deletion-conflict')).toBe(
      true,
    );
    expect(() =>
      applyGlobalBackupSync({
        runtime: target,
        bundleRoot: bundle1,
        proposalId: replan.proposalId,
      }),
    ).toThrow(/deletion-conflict/);
    expect(profileRowCount(target)).toBe(0);
  });

  test('the tombstone travels in a default global bundle and ingests idempotently on a third device', () => {
    const { runtime: source, root } = globalStorageFixture();
    seedProfile(source);
    const bundle1 = join(root, 'bundle-with-profile');
    exportGlobalBackup({ runtime: source, output: bundle1, includeProfile: true });

    const deviceB = harnessRuntime(join(root, 'device-b'));
    const first = planGlobalBackupSync({ runtime: deviceB, bundleRoot: bundle1 });
    applyGlobalBackupSync({ runtime: deviceB, bundleRoot: bundle1, proposalId: first.proposalId });
    const forgetPlan = planForget(deviceB, undefined, { profileKeys: ['communication.language'] });
    applyForget({
      runtime: deviceB,
      request: { profileKeys: ['communication.language'] },
      proposalId: forgetPlan.proposalId,
    });

    // Even a default bundle (profile content opt-out) carries the tombstone.
    const bundle2 = join(root, 'bundle-default');
    exportGlobalBackup({ runtime: deviceB, output: bundle2, includeProfile: false });
    const deviceC = harnessRuntime(join(root, 'device-c'));
    const ingestPlan = planGlobalBackupSync({ runtime: deviceC, bundleRoot: bundle2 });
    expect(ingestPlan.controls?.entries.length ?? 0).toBe(0);
    expect(ingestPlan.controls?.profileEntries).toHaveLength(1);
    const ingested = applyGlobalBackupSync({
      runtime: deviceC,
      bundleRoot: bundle2,
      proposalId: ingestPlan.proposalId,
    });
    expect(ingested.status).toBe('complete');
    expect(ingested.controls?.status).toBe('ingested');

    // Idempotent re-ingestion of the same deletion version.
    const replayPlan = planGlobalBackupSync({ runtime: deviceC, bundleRoot: bundle2 });
    expect(replayPlan.controls?.action).toBe('already-ingested');
    const replay = applyGlobalBackupSync({
      runtime: deviceC,
      bundleRoot: bundle2,
      proposalId: replayPlan.proposalId,
    });
    expect(replay.controls?.status).toBe('already-ingested');

    // The third device now refuses the old profile bundle.
    const revival = planGlobalBackupSync({ runtime: deviceC, bundleRoot: bundle1 });
    expect(revival.conflicts.some((conflict) => conflict.reasonCode === 'deletion-conflict')).toBe(
      true,
    );
    expect(() =>
      applyGlobalBackupSync({
        runtime: deviceC,
        bundleRoot: bundle1,
        proposalId: revival.proposalId,
      }),
    ).toThrow(/deletion-conflict/);
    expect(profileRowCount(deviceC)).toBe(0);
  });

  test('a different profile deletion version conflicts instead of overwriting', () => {
    const { runtime: source, root } = globalStorageFixture();
    seedProfile(source);
    const bundle1 = join(root, 'bundle-with-profile');
    exportGlobalBackup({ runtime: source, output: bundle1, includeProfile: true });
    const target = harnessRuntime(join(root, 'device-b'));
    const first = planGlobalBackupSync({ runtime: target, bundleRoot: bundle1 });
    applyGlobalBackupSync({ runtime: target, bundleRoot: bundle1, proposalId: first.proposalId });
    const forgetPlan = planForget(target, undefined, { profileKeys: ['communication.language'] });
    applyForget({
      runtime: target,
      request: { profileKeys: ['communication.language'] },
      proposalId: forgetPlan.proposalId,
    });
    const db = openStorageDb(target.memoryHome, { readOnly: true });
    let firstDigest = '';
    try {
      firstDigest =
        readDeletionControl(db, 'global', 'communication.language')?.content_digest ?? '';
    } finally {
      db.close();
    }
    expect(firstDigest).not.toBe('');

    // Re-create and forget again: a newer deletion version exists locally.
    seedProfile(target);
    const secondForget = planForget(target, undefined, {
      profileKeys: ['communication.language'],
    });
    applyForget({
      runtime: target,
      request: { profileKeys: ['communication.language'] },
      proposalId: secondForget.proposalId,
    });
    const bundle2 = join(root, 'bundle-new-tombstone');
    exportGlobalBackup({ runtime: target, output: bundle2, includeProfile: false });
    const deviceC = harnessRuntime(join(root, 'device-c'));
    const ingest = planGlobalBackupSync({ runtime: deviceC, bundleRoot: bundle2 });
    applyGlobalBackupSync({ runtime: deviceC, bundleRoot: bundle2, proposalId: ingest.proposalId });

    // A control file claiming the older deletion version must conflict, never
    // overwrite the newer tombstone.
    const oldControls: DeletionControlsFile = {
      format: 'kyrbis-deletion-controls',
      schemaVersion: 2,
      kind: 'deletion-controls',
      controls: [],
      profileControls: [
        {
          key: 'communication.language',
          contentDigest: firstDigest,
          deletedAt: '2026-11-30T00:00:00.000Z',
        },
      ],
      controlDigest: '',
    };
    oldControls.controlDigest = deletionControlDigest(oldControls);
    const bundleOld = join(root, 'bundle-old-version');
    writeSyncBundle(
      bundleOld,
      [{ path: 'control/deletions.json', content: canonicalJsonFile(oldControls) }],
      { scope: 'global' },
    );
    const replan = planGlobalBackupSync({ runtime: deviceC, bundleRoot: bundleOld });
    expect(replan.conflicts.some((conflict) => conflict.reasonCode === 'deletion-conflict')).toBe(
      true,
    );
    expect(() =>
      applyGlobalBackupSync({
        runtime: deviceC,
        bundleRoot: bundleOld,
        proposalId: replan.proposalId,
      }),
    ).toThrow(/deletion-conflict/);
    const dbC = openStorageDb(deviceC.memoryHome, { readOnly: true });
    try {
      const row = readDeletionControl(dbC, 'global', 'communication.language');
      expect(row?.content_digest).not.toBe(firstDigest);
    } finally {
      dbC.close();
    }
  });
});
