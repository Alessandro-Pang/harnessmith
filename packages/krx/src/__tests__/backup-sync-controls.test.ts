import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import {
  canonicalDeletionControls,
  type DeletionControlsFile,
  deletionControlDigest,
  inspectProjectBackup,
} from '../lib/backup/bundle/backup-contract.js';
import { exportProjectBackup } from '../lib/backup/bundle/backup-export.js';
import { applyProjectBackupSync, planProjectBackupSync } from '../lib/backup/sync/index.js';
import { readSyncBase } from '../lib/backup/sync/sync-base.js';
import { readDeletionControl } from '../lib/backup/sync/sync-controls.js';
import { canonicalJsonFile } from '../lib/memory/storage/canonical-json.js';
import { newMemoryId } from '../lib/memory/storage/memory-identity.js';
import { openStorageDb } from '../lib/memory/storage/storage-db.js';
import { withStorageTransaction } from '../lib/memory/storage/storage-transaction.js';
import {
  bindSyncTarget,
  bundleFromStorage,
  recordPairResources,
  seedStorageFinding,
  syncFixture,
  updateStorageRecord,
  writeSyncBundle,
} from './helpers/backup-sync.js';

function seedControl(
  runtime: ReturnType<typeof syncFixture>['runtime'],
  projectRoot: string,
  namespace: string,
  memoryId: string,
  contentDigest: string,
): void {
  withStorageTransaction(runtime, projectRoot, ({ db, now }) => {
    db.prepare(
      `INSERT INTO deletion_controls (
        control_id, namespace, memory_id, typed_identity, parent_content_digest,
        content_digest, deleted_at, proposal_id, control_digest
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      `ctl_${memoryId.slice(4, 36)}`,
      namespace,
      memoryId,
      JSON.stringify({ type: 'finding', kind: 'distilled' }),
      null,
      contentDigest,
      now,
      `sha256:${'e'.repeat(64)}`,
      `sha256:${'d'.repeat(64)}`,
    );
  });
}

describe('deletion-control ingestion (T07-04)', () => {
  test('controls ingest independently and records still apply when clean', () => {
    const { runtime, targetRuntime, sourceRoot, targetRoot, root } = syncFixture();
    const seeded = seedStorageFinding(runtime, sourceRoot);
    const deletedId = newMemoryId();
    seedControl(runtime, sourceRoot, seeded.namespace, deletedId, `sha256:${'c'.repeat(64)}`);
    const bundleRoot = join(root, 'bundle');
    exportProjectBackup({ runtime, projectRoot: sourceRoot, output: bundleRoot });
    const inspected = inspectProjectBackup(bundleRoot);
    expect(inspected.resources.some((resource) => resource.role === 'deletion-controls')).toBe(
      true,
    );
    bindSyncTarget(targetRuntime, targetRoot, bundleRoot);
    const proposal = planProjectBackupSync({
      runtime: targetRuntime,
      bundleRoot,
      projectRoot: targetRoot,
    });
    expect(proposal.controls?.action).toBe('ingest');
    const result = applyProjectBackupSync({
      runtime: targetRuntime,
      bundleRoot,
      projectRoot: targetRoot,
      proposalId: proposal.proposalId,
    });
    expect(result.status).toBe('complete');
    expect(result.controls?.status).toBe('ingested');
    const targetMemory = bindSyncTarget(targetRuntime, targetRoot, bundleRoot);
    const db = openStorageDb(targetMemory, { readOnly: true });
    try {
      expect(readDeletionControl(db, seeded.namespace, deletedId)).toBeDefined();
    } finally {
      db.close();
    }
  });

  test('records conflict returns controls-applied/records-blocked without advancing base', () => {
    const { runtime, targetRuntime, sourceRoot, targetRoot, root } = syncFixture();
    const seeded = seedStorageFinding(runtime, sourceRoot);
    const bundle1 = join(root, 'bundle1');
    bundleFromStorage(runtime, sourceRoot, bundle1);
    bindSyncTarget(targetRuntime, targetRoot, bundle1);
    const first = planProjectBackupSync({
      runtime: targetRuntime,
      bundleRoot: bundle1,
      projectRoot: targetRoot,
    });
    applyProjectBackupSync({
      runtime: targetRuntime,
      bundleRoot: bundle1,
      projectRoot: targetRoot,
      proposalId: first.proposalId,
    });
    // Source deletes an identity and updates the shared record; target diverges.
    const deletedId = newMemoryId();
    seedControl(runtime, sourceRoot, seeded.namespace, deletedId, `sha256:${'c'.repeat(64)}`);
    updateStorageRecord(runtime, sourceRoot, seeded.memoryId, '# 结论\n\nSource v2.\n');
    updateStorageRecord(targetRuntime, targetRoot, seeded.memoryId, '# 结论\n\nTarget diverged.\n');
    const bundle2 = join(root, 'bundle2');
    exportProjectBackup({ runtime, projectRoot: sourceRoot, output: bundle2 });
    const proposal = planProjectBackupSync({
      runtime: targetRuntime,
      bundleRoot: bundle2,
      projectRoot: targetRoot,
    });
    expect(proposal.conflicts.some((conflict) => conflict.reasonCode === 'both-changed')).toBe(
      true,
    );
    const result = applyProjectBackupSync({
      runtime: targetRuntime,
      bundleRoot: bundle2,
      projectRoot: targetRoot,
      proposalId: proposal.proposalId,
    });
    expect(result.status).toBe('controls-applied-records-blocked');
    expect(result.controls?.status).toBe('ingested');
    expect(result.appliedKeys).toEqual([]);
    const base = readSyncBase(
      targetRuntime.stateRoot,
      'project',
      seeded.namespace.slice('project:'.length),
    );
    expect(base?.applied?.bundleDigest).toBe(first.bundleDigest);
    const targetMemory = bindSyncTarget(targetRuntime, targetRoot, bundle1);
    const db = openStorageDb(targetMemory, { readOnly: true });
    try {
      expect(readDeletionControl(db, seeded.namespace, deletedId)).toBeDefined();
    } finally {
      db.close();
    }
    // Idempotent replay returns the same partial result, never a full success.
    const replay = applyProjectBackupSync({
      runtime: targetRuntime,
      bundleRoot: bundle2,
      projectRoot: targetRoot,
      proposalId: proposal.proposalId,
    });
    expect(replay.status).toBe('controls-applied-records-blocked');
  });

  test('an ingested tombstone blocks later create and adoption (no resurrection)', () => {
    const { runtime, targetRuntime, sourceRoot, targetRoot, root } = syncFixture();
    const seeded = seedStorageFinding(runtime, sourceRoot);
    const deletedId = newMemoryId();
    const deletedDigest = `sha256:${'c'.repeat(64)}`;
    seedControl(runtime, sourceRoot, seeded.namespace, deletedId, deletedDigest);
    const bundleRoot = join(root, 'bundle');
    exportProjectBackup({ runtime, projectRoot: sourceRoot, output: bundleRoot });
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
    // A later bundle re-carries the deleted identity as a genesis record.
    const resurrection = join(root, 'resurrection');
    const pair = recordPairResources(seeded.namespace, deletedId, { title: 'Resurrected' });
    const controls: DeletionControlsFile = {
      format: 'kyrbis-deletion-controls',
      schemaVersion: 2,
      kind: 'deletion-controls',
      controls: canonicalDeletionControls([]),
      controlDigest: '',
    };
    controls.controlDigest = deletionControlDigest(controls);
    writeSyncBundle(
      resurrection,
      [...pair, { path: 'control/deletions.json', content: canonicalJsonFile(controls) }],
      { projectId: seeded.namespace.slice('project:'.length) },
    );
    const replan = planProjectBackupSync({
      runtime: targetRuntime,
      bundleRoot: resurrection,
      projectRoot: targetRoot,
    });
    const deletedRecord = replan.records.find((record) => record.memoryId === deletedId);
    expect(deletedRecord?.action).toBe('conflict');
    expect(deletedRecord?.conflictReason).toBe('deletion-conflict');
    expect(() =>
      applyProjectBackupSync({
        runtime: targetRuntime,
        bundleRoot: resurrection,
        projectRoot: targetRoot,
        proposalId: replan.proposalId,
      }),
    ).toThrow(/deletion-conflict/);
    const targetMemory = bindSyncTarget(targetRuntime, targetRoot, bundleRoot);
    const db = openStorageDb(targetMemory, { readOnly: true });
    try {
      expect(
        db
          .prepare('SELECT COUNT(*) AS total FROM memory_documents WHERE memory_id = ?')
          .get(deletedId) as { total: number },
      ).toEqual({ total: 0 });
    } finally {
      db.close();
    }
  });
});
