import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import {
  bundleFromStorage,
  recordPairResources,
  seedStorageFinding,
  syncFixture,
  updateStorageRecord,
  writeSyncBundle,
} from '../../../../__tests__/helpers/backup-sync.js';
import { globalStorageFixture } from '../../../../__tests__/helpers/memory-storage.js';
import { centralProjectMemoryRoot } from '../../../memory/project/central-store.js';
import {
  backupRegistryRoot,
  readProjectBinding,
} from '../../../memory/project/project-registry-files.js';
import { canonicalJsonFile } from '../../../memory/storage/canonical-json.js';
import { openStorageDb } from '../../../memory/storage/storage-db.js';
import { withStorageTransaction } from '../../../memory/storage/storage-transaction.js';
import { resolveProjectRoot } from '../../../workspace/project-snapshot.js';
import {
  canonicalDeletionControls,
  type DeletionControlsFile,
  deletionControlDigest,
} from '../../bundle/backup-contract.js';
import { readSyncBase } from '../../sync/sync-base.js';
import {
  applyGlobalBackupRestore,
  applyProjectBackupRestore,
  planGlobalBackupRestore,
  planProjectBackupRestore,
} from '../backup-restore.js';
import { applyRecordRestoreWithinLock } from '../restore-apply-records.js';

/**
 * The in-lock conflict recheck (assertNoRestoreConflicts) is defense in depth:
 * the outer read-only gate normally intercepts conflicts first, so these tests
 * drive the real exported lock boundary directly, exactly as backup-restore
 * invokes it inside withStorageTransaction. The recheck must name every
 * conflict path + reasonCode and write nothing.
 */
function captureError(attempt: () => unknown): Error {
  try {
    attempt();
  } catch (error) {
    return error as Error;
  }
  throw new Error('Expected the in-lock conflict recheck to throw');
}

function rowCount(db: { prepare: (sql: string) => { get: () => unknown } }, table: string): number {
  return (db.prepare(`SELECT COUNT(*) AS total FROM ${table}`).get() as { total: number }).total;
}

describe('restore in-lock conflict recheck', () => {
  test('a tombstoned global bundle throws path+reasonCode inside the lock with zero writes', () => {
    const { runtime: target, root } = globalStorageFixture();
    const memoryIds = [
      'mem_0123456789abcdef0123456789abcdef',
      'mem_fedcba9876543210fedcba9876543210',
    ];
    const pairs = memoryIds.map((memoryId) => recordPairResources('global', memoryId));
    const tombstones = pairs.map((pair) => {
      const metadata = JSON.parse(pair[0].content) as { memoryId: string; contentDigest: string };
      return {
        namespace: 'global' as const,
        memoryId: metadata.memoryId,
        typedIdentity: { type: 'finding' as const, kind: 'distilled' as const },
        contentDigest: metadata.contentDigest,
        deletedAt: '2026-11-29T00:00:00.000Z',
      };
    });
    const controls: DeletionControlsFile = {
      format: 'kyrbis-deletion-controls',
      schemaVersion: 2,
      kind: 'deletion-controls',
      controls: canonicalDeletionControls(tombstones),
      controlDigest: '',
    };
    controls.controlDigest = deletionControlDigest(controls);
    const bundleRoot = join(root, 'bundle-tombstoned');
    writeSyncBundle(
      bundleRoot,
      [...pairs.flat(), { path: 'control/deletions.json', content: canonicalJsonFile(controls) }],
      { scope: 'global' },
    );
    const proposal = planGlobalBackupRestore({ runtime: target, bundleRoot });
    expect(proposal.conflicts).toHaveLength(2);
    expect(
      proposal.conflicts.every((conflict) => conflict.reasonCode === 'deletion-conflict'),
    ).toBe(true);
    // The outer gate intercepts first; the in-lock defense is exercised at its
    // real boundary below, with the same proposal the lock would recompute.
    expect(() =>
      applyGlobalBackupRestore({ runtime: target, bundleRoot, proposalId: proposal.proposalId }),
    ).toThrow(/deletion-conflict/);
    withStorageTransaction(target, 'global', ({ root: storageRoot, db, now }) => {
      const error = captureError(() =>
        applyRecordRestoreWithinLock(
          target,
          bundleRoot,
          undefined,
          proposal.proposalId,
          storageRoot,
          db,
          now,
        ),
      );
      expect(error.message).toContain('Restore has conflicts:');
      for (const conflict of proposal.conflicts) {
        expect(error.message).toContain(`${conflict.path} (${conflict.reasonCode})`);
      }
    });
    const db = openStorageDb(target.memoryHome, { readOnly: true });
    try {
      expect(rowCount(db, 'memory_documents')).toBe(0);
      expect(rowCount(db, 'deletion_controls')).toBe(0);
    } finally {
      db.close();
    }
    expect(existsSync(join(backupRegistryRoot(target.stateRoot), 'restores'))).toBe(false);
    expect(readSyncBase(target.stateRoot, 'global')).toBeUndefined();
  });

  test('drift discovered by the in-lock replan throws and leaves the restored record untouched', () => {
    const { runtime, targetRuntime, sourceRoot, targetRoot, root } = syncFixture();
    const seeded = seedStorageFinding(runtime, sourceRoot);
    const bundle1 = join(root, 'bundle1');
    bundleFromStorage(runtime, sourceRoot, bundle1);
    const first = planProjectBackupRestore({
      runtime: targetRuntime,
      bundleRoot: bundle1,
      projectRoot: targetRoot,
    });
    applyProjectBackupRestore({
      runtime: targetRuntime,
      bundleRoot: bundle1,
      projectRoot: targetRoot,
      proposalId: first.proposalId,
    });

    // Both devices diverge after the completed restore: the lock-internal
    // replan of bundle2 must classify the record as both-changed.
    updateStorageRecord(
      targetRuntime,
      targetRoot,
      seeded.memoryId,
      '# 结论\n\nTarget diverged after restore.\n',
    );
    updateStorageRecord(
      runtime,
      sourceRoot,
      seeded.memoryId,
      '# 结论\n\nSource diverged after restore.\n',
    );
    const bundle2 = join(root, 'bundle2');
    bundleFromStorage(runtime, sourceRoot, bundle2);
    const replan = planProjectBackupRestore({
      runtime: targetRuntime,
      bundleRoot: bundle2,
      projectRoot: targetRoot,
    });
    expect(replan.conflicts.some((conflict) => conflict.reasonCode === 'both-changed')).toBe(true);
    expect(() =>
      applyProjectBackupRestore({
        runtime: targetRuntime,
        bundleRoot: bundle2,
        projectRoot: targetRoot,
        proposalId: replan.proposalId,
      }),
    ).toThrow(/both-changed/);

    const binding = readProjectBinding(targetRuntime.stateRoot, targetRoot);
    if (!binding) throw new Error('Expected the restored target binding');
    const memoryRoot = centralProjectMemoryRoot(targetRuntime, binding.projectId);
    const readRow = () => {
      const db = openStorageDb(memoryRoot, { readOnly: true });
      try {
        return db
          .prepare(
            'SELECT content_digest, revision FROM memory_documents WHERE memory_id = ? LIMIT 1',
          )
          .get(seeded.memoryId) as { content_digest: string; revision: number } | undefined;
      } finally {
        db.close();
      }
    };
    const rowBefore = readRow();
    expect(rowBefore).toBeDefined();
    const baseBefore = readSyncBase(targetRuntime.stateRoot, 'project', binding.projectId);
    const resolvedTarget = resolveProjectRoot(targetRoot);
    withStorageTransaction(targetRuntime, resolvedTarget, ({ root: storageRoot, db, now }) => {
      const error = captureError(() =>
        applyRecordRestoreWithinLock(
          targetRuntime,
          bundle2,
          resolvedTarget,
          replan.proposalId,
          storageRoot,
          db,
          now,
        ),
      );
      expect(error.message).toContain('Restore has conflicts:');
      for (const conflict of replan.conflicts) {
        expect(error.message).toContain(`${conflict.path} (${conflict.reasonCode})`);
      }
    });
    // Zero writes: the divergent local record, base and journal set are intact.
    expect(readRow()).toEqual(rowBefore);
    expect(readSyncBase(targetRuntime.stateRoot, 'project', binding.projectId)).toEqual(baseBefore);
    const driftedJournal = join(
      backupRegistryRoot(targetRuntime.stateRoot),
      'restores',
      `${createHash('sha256').update(replan.proposalId).digest('hex')}.json`,
    );
    expect(existsSync(driftedJournal)).toBe(false);
  });
});
