import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { harnessRuntime } from '../../../../../__tests__/helpers/harness.js';
import { globalStorageFixture } from '../../../../../__tests__/helpers/memory-storage.js';
import {
  readProfileEntry,
  reconcileProfileEntry,
} from '../../../../memory/profile/profile-store.js';
import { openStorageDb } from '../../../../memory/storage/storage-db.js';
import { withStorageTransaction } from '../../../../memory/storage/storage-transaction.js';
import { exportGlobalBackup, inspectProjectBackup } from '../../../bundle/backup-export.js';
import { applyGlobalBackupSync, planGlobalBackupSync } from '../../index.js';

/**
 * WP7 review item 8: profile apply must persist the portable updatedAt, not the
 * local apply clock, so the stored row stays consistent with its contentDigest
 * across apply → export → inspect.
 */
describe('sync profile apply keeps portable identity', () => {
  test('apply → export → inspect round-trips the profile digest', () => {
    const { runtime: source, root } = globalStorageFixture();
    withStorageTransaction(source, 'global', ({ db, now }) => {
      const result = reconcileProfileEntry(
        db,
        {
          key: 'communication.language',
          value: 'Always answer in Chinese',
          evidence: 'explicit',
          confidence: 'high',
          sourceRef: 'test:profile-portable',
        },
        now,
      );
      if (result.action === 'blocked' || result.action === 'conflict') {
        throw new Error('Profile seed failed');
      }
    });
    const bundleRoot = join(root, 'global-bundle');
    exportGlobalBackup({ runtime: source, output: bundleRoot, includeProfile: true });
    const inspected = inspectProjectBackup(bundleRoot);
    const profileResource = inspected.resources.find((resource) => resource.role === 'profile');
    expect(profileResource).toBeDefined();
    const portable = JSON.parse(profileResource?.content ?? '{}') as { updatedAt: string };

    const target = harnessRuntime(join(root, 'device-b'));
    const proposal = planGlobalBackupSync({ runtime: target, bundleRoot });
    expect(proposal.records.some((record) => record.kind === 'profile')).toBe(true);
    const result = applyGlobalBackupSync({
      runtime: target,
      bundleRoot,
      proposalId: proposal.proposalId,
    });
    expect(result.status).toBe('complete');

    // The stored row must carry the portable updatedAt, matching its digest.
    const db = openStorageDb(target.memoryHome, { readOnly: true });
    try {
      const row = readProfileEntry(db, 'communication.language');
      expect(row?.updated_at).toBe(portable.updatedAt);
    } finally {
      db.close();
    }

    // Re-export from the receiving device and re-inspect: the recomputed
    // profile digest must still match the stored content_digest.
    const reexport = join(root, 'reexport-bundle');
    exportGlobalBackup({ runtime: target, output: reexport, includeProfile: true });
    expect(() => inspectProjectBackup(reexport)).not.toThrow();
  });
});
