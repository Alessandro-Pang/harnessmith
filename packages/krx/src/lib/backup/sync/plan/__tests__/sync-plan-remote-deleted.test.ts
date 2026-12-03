import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { writeSyncBundle } from '../../../../../__tests__/helpers/backup-sync.js';
import { harnessRuntime } from '../../../../../__tests__/helpers/harness.js';
import {
  globalStorageFixture,
  testDocument,
} from '../../../../../__tests__/helpers/memory-storage.js';
import { reconcileProfileEntry } from '../../../../memory/profile/profile-store.js';
import { withStorageTransaction } from '../../../../memory/storage/storage-transaction.js';
import { writeValidatedDocument } from '../../../../memory/storage/write/write-validated.js';
import { exportGlobalBackup, inspectProjectBackup } from '../../../bundle/backup-export.js';
import { applyGlobalBackupSync, planGlobalBackupSync } from '../../index.js';

/**
 * WP7 review item 7: remote-deleted must only judge categories the bundle
 * actually selects. A default global bundle (includeProfile=false) never
 * carries profiles, so an opted-in local profile is not a remote deletion.
 */
describe('remote-deleted is scoped to bundle selection categories', () => {
  test('profile opt-in survives a later default global bundle; shared updates apply', () => {
    const { runtime: source, root } = globalStorageFixture();
    withStorageTransaction(source, 'global', ({ root, db, now }) => {
      const profile = reconcileProfileEntry(
        db,
        {
          key: 'communication.language',
          value: 'Always answer in Chinese',
          evidence: 'explicit',
          confidence: 'high',
          sourceRef: 'test:remote-deleted',
        },
        now,
      );
      if (profile.action === 'blocked' || profile.action === 'conflict') {
        throw new Error('Profile seed failed');
      }
      const shared = writeValidatedDocument(
        root,
        db,
        {
          ...testDocument('global:shared', { kind: 'distilled', retention: 'durable' }),
          writer: 'global-shared',
        },
        { now },
      );
      if (shared.status !== 'committed') throw new Error('Shared seed failed');
    });
    const bundle1 = join(root, 'bundle-with-profile');
    exportGlobalBackup({ runtime: source, output: bundle1, includeProfile: true });

    const target = harnessRuntime(join(root, 'device-b'));
    const first = planGlobalBackupSync({ runtime: target, bundleRoot: bundle1 });
    expect(first.conflicts).toEqual([]);
    applyGlobalBackupSync({ runtime: target, bundleRoot: bundle1, proposalId: first.proposalId });

    // The source now exports a default global bundle: profiles are not a
    // selected category, shared findings are.
    const bundle2 = join(root, 'bundle-default');
    exportGlobalBackup({ runtime: source, output: bundle2, includeProfile: false });
    const second = planGlobalBackupSync({ runtime: target, bundleRoot: bundle2 });
    expect(second.conflicts).toEqual([]);
    expect(second.records.some((record) => record.kind === 'profile')).toBe(false);
    const applied = applyGlobalBackupSync({
      runtime: target,
      bundleRoot: bundle2,
      proposalId: second.proposalId,
    });
    expect(applied.status).toBe('complete');

    // A shared update in a default bundle is still receivable after opt-in.
    withStorageTransaction(source, 'global', ({ root, db, now }) => {
      const rows = db
        .prepare(
          "SELECT memory_id, revision, created_at FROM memory_documents WHERE namespace = 'global:shared' LIMIT 1",
        )
        .all() as Array<{ memory_id: string; revision: number; created_at: string }>;
      const row = rows[0];
      if (!row) throw new Error('Shared record missing');
      const outcome = writeValidatedDocument(
        root,
        db,
        {
          ...testDocument(
            'global:shared',
            {
              memoryId: row.memory_id,
              kind: 'distilled',
              retention: 'durable',
              createdAt: row.created_at,
              updatedAt: now,
            },
            '# 结论\n\nShared version two.\n',
          ),
          expectedRevision: row.revision,
          writer: 'global-shared',
        },
        { now },
      );
      if (outcome.status !== 'committed') throw new Error('Shared update failed');
    });
    const bundle3 = join(root, 'bundle-default-v2');
    exportGlobalBackup({ runtime: source, output: bundle3, includeProfile: false });
    const third = planGlobalBackupSync({ runtime: target, bundleRoot: bundle3 });
    expect(third.conflicts).toEqual([]);
    expect(
      third.records.some(
        (record) => record.kind === 'record' && record.action === 'update-fast-forward',
      ),
    ).toBe(true);
    const updated = applyGlobalBackupSync({
      runtime: target,
      bundleRoot: bundle3,
      proposalId: third.proposalId,
    });
    expect(updated.status).toBe('complete');
  });

  test('a missing record category still reports remote-deleted', () => {
    const { runtime: source, root } = globalStorageFixture();
    withStorageTransaction(source, 'global', ({ root, db, now }) => {
      const profile = reconcileProfileEntry(
        db,
        {
          key: 'communication.language',
          value: 'Always answer in Chinese',
          evidence: 'explicit',
          confidence: 'high',
          sourceRef: 'test:remote-deleted-record',
        },
        now,
      );
      if (profile.action === 'blocked' || profile.action === 'conflict') {
        throw new Error('Profile seed failed');
      }
      const shared = writeValidatedDocument(
        root,
        db,
        {
          ...testDocument('global:shared', { kind: 'distilled', retention: 'durable' }),
          writer: 'global-shared',
        },
        { now },
      );
      if (shared.status !== 'committed') throw new Error('Shared seed failed');
    });
    const bundle1 = join(root, 'bundle-full');
    exportGlobalBackup({ runtime: source, output: bundle1, includeProfile: true });
    const target = harnessRuntime(join(root, 'device-b'));
    const first = planGlobalBackupSync({ runtime: target, bundleRoot: bundle1 });
    applyGlobalBackupSync({ runtime: target, bundleRoot: bundle1, proposalId: first.proposalId });

    // A bundle that selects profiles but drops the shared record category
    // member must still surface remote-deleted for the trusted base identity.
    const profileResource = inspectProjectBackup(bundle1).resources.find(
      (resource) => resource.role === 'profile',
    );
    if (!profileResource) throw new Error('Profile resource missing');
    const bundle2 = join(root, 'bundle-profile-only');
    writeSyncBundle(
      bundle2,
      [{ path: profileResource.path, content: profileResource.content, role: 'profile' }],
      { scope: 'global', includeProfile: true },
    );
    const second = planGlobalBackupSync({ runtime: target, bundleRoot: bundle2 });
    expect(second.conflicts.some((conflict) => conflict.reasonCode === 'remote-deleted')).toBe(
      true,
    );
  });
});
