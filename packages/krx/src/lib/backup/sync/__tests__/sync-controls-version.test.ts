import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import {
  bindSyncTarget,
  seedStorageFinding,
  syncFixture,
  writeSyncBundle,
} from '../../../../__tests__/helpers/backup-sync.js';
import { storageFixture } from '../../../../__tests__/helpers/memory-storage.js';
import { canonicalJsonFile } from '../../../memory/storage/canonical-json.js';
import { newMemoryId } from '../../../memory/storage/memory-identity.js';
import { openStorageDb } from '../../../memory/storage/storage-db.js';
import { withStorageTransaction } from '../../../memory/storage/storage-transaction.js';
import {
  canonicalDeletionControls,
  type DeletionControlEntry,
  type DeletionControlsFile,
  deletionControlDigest,
  inspectProjectBackup,
} from '../../bundle/backup-contract.js';
import { exportProjectBackup } from '../../bundle/backup-export.js';
import { applyProjectBackupSync, planProjectBackupSync } from '../index.js';
import type { SyncControlsProposal } from '../sync-contract.js';
import { ingestDeletionControls, readDeletionControl } from '../sync-controls.js';

/**
 * WP7 review item 10: deletion-control ingestion is idempotent for the same
 * deletion, but a different deletion version for the same identity is an
 * explicit conflict — never a silent sequential overwrite.
 */
function controlsProposal(
  entries: DeletionControlEntry[],
  controlDigest: string,
): SyncControlsProposal {
  return {
    resourcePath: 'control/deletions.json',
    resourceSha256: `sha256:${'a'.repeat(64)}`,
    controlDigest,
    entries,
    profileEntries: [],
    action: 'ingest',
  };
}

function entryFor(
  namespace: DeletionControlEntry['namespace'],
  memoryId: string,
  contentDigest: string,
): DeletionControlEntry {
  return {
    namespace,
    memoryId,
    typedIdentity: { type: 'finding', kind: 'distilled' },
    contentDigest,
    deletedAt: '2026-11-30T00:00:00.000Z',
  };
}

describe('deletion-control version identity', () => {
  test('same deletion is idempotent; a different version conflicts without overwrite', () => {
    const fixture = storageFixture();
    const memoryId = newMemoryId();
    const digest1 = `sha256:${'c'.repeat(64)}`;
    const digest2 = `sha256:${'d'.repeat(64)}`;
    const fileDigest1 = `sha256:${'1'.repeat(64)}`;
    const fileDigest2 = `sha256:${'2'.repeat(64)}`;
    const fileDigest3 = `sha256:${'3'.repeat(64)}`;
    const proposalId = `sha256:${'e'.repeat(64)}`;

    withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ db }) => {
      const first = ingestDeletionControls(
        db,
        proposalId,
        controlsProposal([entryFor(fixture.namespace, memoryId, digest1)], fileDigest1),
      );
      expect(first.status).toBe('ingested');

      // Exact replay: idempotent.
      const replay = ingestDeletionControls(
        db,
        proposalId,
        controlsProposal([entryFor(fixture.namespace, memoryId, digest1)], fileDigest1),
      );
      expect(replay.status).toBe('already-ingested');
      expect(replay.unchanged).toBe(1);

      // Same deletion version carried by a different control file: still
      // idempotent, and the original row is never overwritten.
      const sameVersion = ingestDeletionControls(
        db,
        `sha256:${'f'.repeat(64)}`,
        controlsProposal([entryFor(fixture.namespace, memoryId, digest1)], fileDigest2),
      );
      expect(sameVersion.unchanged).toBe(1);
      const row = readDeletionControl(db, fixture.namespace, memoryId);
      expect(row?.content_digest).toBe(digest1);
      expect(row?.control_digest).toBe(fileDigest1);
      expect(row?.proposal_id).toBe(proposalId);

      // A different deletion version must fail closed as an explicit conflict.
      expect(() =>
        ingestDeletionControls(
          db,
          `sha256:${'9'.repeat(64)}`,
          controlsProposal([entryFor(fixture.namespace, memoryId, digest2)], fileDigest3),
        ),
      ).toThrow(/deletion-conflict/);
      const after = readDeletionControl(db, fixture.namespace, memoryId);
      expect(after?.content_digest).toBe(digest1);
      expect(after?.control_digest).toBe(fileDigest1);
    });
  });

  test('sync plan names the deletion-version conflict and apply never overwrites', () => {
    const { runtime, targetRuntime, sourceRoot, targetRoot, root } = syncFixture();
    const seeded = seedStorageFinding(runtime, sourceRoot);
    const deletedId = newMemoryId();
    const digest1 = `sha256:${'c'.repeat(64)}`;
    const digest2 = `sha256:${'d'.repeat(64)}`;
    const projectId = seeded.namespace.slice('project:'.length);

    withStorageTransaction(runtime, sourceRoot, ({ db, now }) => {
      db.prepare(
        `INSERT INTO deletion_controls (
          control_id, namespace, memory_id, typed_identity, parent_content_digest,
          content_digest, deleted_at, proposal_id, control_digest
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        `ctl_${deletedId.slice(4, 36)}`,
        seeded.namespace,
        deletedId,
        JSON.stringify({ type: 'finding', kind: 'distilled' }),
        null,
        digest1,
        now,
        `sha256:${'e'.repeat(64)}`,
        `sha256:${'1'.repeat(64)}`,
      );
    });
    const bundle1 = join(root, 'bundle-v1');
    exportProjectBackup({ runtime, projectRoot: sourceRoot, output: bundle1 });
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

    // Same records, but the control file now claims a different deletion
    // version for the same identity.
    const controls2: DeletionControlsFile = {
      format: 'kyrbis-deletion-controls',
      schemaVersion: 2,
      kind: 'deletion-controls',
      controls: canonicalDeletionControls([entryFor(seeded.namespace, deletedId, digest2)]),
      controlDigest: '',
    };
    controls2.controlDigest = deletionControlDigest(controls2);
    const bundle2 = join(root, 'bundle-v2');
    writeSyncBundle(
      bundle2,
      inspectProjectBackup(bundle1).resources.map((resource) =>
        resource.role === 'deletion-controls'
          ? { path: resource.path, content: canonicalJsonFile(controls2), role: resource.role }
          : { path: resource.path, content: resource.content, role: resource.role },
      ),
      { projectId },
    );
    const second = planProjectBackupSync({
      runtime: targetRuntime,
      bundleRoot: bundle2,
      projectRoot: targetRoot,
    });
    expect(second.conflicts.some((conflict) => conflict.reasonCode === 'deletion-conflict')).toBe(
      true,
    );
    expect(() =>
      applyProjectBackupSync({
        runtime: targetRuntime,
        bundleRoot: bundle2,
        projectRoot: targetRoot,
        proposalId: second.proposalId,
      }),
    ).toThrow(/deletion-conflict/);
    const targetMemory = bindSyncTarget(targetRuntime, targetRoot, bundle1);
    const db = openStorageDb(targetMemory, { readOnly: true });
    try {
      const row = readDeletionControl(db, seeded.namespace, deletedId);
      expect(row?.content_digest).toBe(digest1);
    } finally {
      db.close();
    }
  });
});
