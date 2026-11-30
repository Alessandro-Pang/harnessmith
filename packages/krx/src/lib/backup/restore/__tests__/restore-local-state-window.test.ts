import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import {
  bindSyncTarget,
  bundleFromStorage,
  seedStorageFinding,
  syncFixture,
} from '../../../../__tests__/helpers/backup-sync.js';
import { openStorageDb } from '../../../memory/storage/storage-db.js';
import { withStorageTransaction } from '../../../memory/storage/storage-transaction.js';
import { applyForget } from '../../forget/forget-apply.js';
import { planForget } from '../../forget/forget-plan.js';
import { applyProjectBackupSync, planProjectBackupSync } from '../../sync/index.js';
import { applyProjectBackupRestore } from '../backup-restore.js';
import { planProjectBackupRestoreDetailed } from '../restore-plan.js';

/**
 * Final-review Backup P1 #2: readRestoreLocalState used SQL LIMIT 4097 and then
 * built a Set/Map, so boundedAll could never observe truncation (the SQL itself
 * caps the rows). A target tombstone sorted after row 4097 was invisible and the
 * identity could be resurrected by an old bundle. Local state must be read per
 * bundle identity (keyed) so any tombstone is detected regardless of table size,
 * without an unbounded full-table scan, and legitimate restores must not regress.
 */
const fillerDigest = `sha256:${'a'.repeat(64)}`;
const lastMemoryId = `mem_${'f'.repeat(32)}`;

function fillerMemoryId(index: number): string {
  return `mem_${index.toString(16).padStart(32, '0')}`;
}

/** Insert 4097 tombstones that all sort before the real target identity. */
function seedFillerControls(
  runtime: ReturnType<typeof syncFixture>['runtime'],
  projectRoot: string,
  namespace: string,
): void {
  withStorageTransaction(runtime, projectRoot, ({ db, now }) => {
    const insert = db.prepare(
      `INSERT INTO deletion_controls (
        control_id, namespace, memory_id, typed_identity, parent_content_digest,
        content_digest, deleted_at, proposal_id, control_digest
      ) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?)`,
    );
    for (let index = 1; index <= 4097; index += 1) {
      insert.run(
        `ctl_filler_${index}`,
        namespace,
        fillerMemoryId(index),
        '{"type":"finding","kind":"distilled"}',
        fillerDigest,
        now,
        fillerDigest,
        fillerDigest,
      );
    }
  });
}

/** Insert 4097 document rows that all sort before the real target identity. */
function seedFillerDocuments(
  runtime: ReturnType<typeof syncFixture>['runtime'],
  projectRoot: string,
  namespace: string,
): void {
  withStorageTransaction(runtime, projectRoot, ({ db, now }) => {
    const insert = db.prepare(
      `INSERT INTO memory_documents (
        memory_id, namespace, body_path, type, kind, status, title, disclosure,
        created_at, updated_at, semantic_digest, content_digest, revision
      ) VALUES (?, ?, ?, 'finding', 'distilled', 'active', 'filler', 'project', ?, ?, ?, ?, 1)`,
    );
    for (let index = 1; index <= 4097; index += 1) {
      const memoryId = fillerMemoryId(index);
      insert.run(
        memoryId,
        namespace,
        `content/filler/${memoryId}.md`,
        now,
        now,
        fillerDigest,
        fillerDigest,
      );
    }
  });
}

function documentCount(memoryRoot: string, memoryId: string): number {
  const db = openStorageDb(memoryRoot, { readOnly: true });
  try {
    return (
      db
        .prepare('SELECT COUNT(*) AS total FROM memory_documents WHERE memory_id = ?')
        .get(memoryId) as { total: number }
    ).total;
  } finally {
    db.close();
  }
}

describe('restore local state beyond the 4097 row window', () => {
  test('a target tombstone after row 4097 still blocks revival', () => {
    const { runtime, targetRuntime, sourceRoot, targetRoot, root } = syncFixture();
    const seeded = seedStorageFinding(runtime, sourceRoot, {
      memoryId: lastMemoryId,
      title: 'Revival target',
    });
    const bundle = join(root, 'bundle');
    bundleFromStorage(runtime, sourceRoot, bundle);
    const memoryRoot = bindSyncTarget(targetRuntime, targetRoot, bundle);
    const sync = planProjectBackupSync({
      runtime: targetRuntime,
      bundleRoot: bundle,
      projectRoot: targetRoot,
    });
    applyProjectBackupSync({
      runtime: targetRuntime,
      bundleRoot: bundle,
      projectRoot: targetRoot,
      proposalId: sync.proposalId,
    });
    const forget = planForget(targetRuntime, targetRoot, { memoryIds: [seeded.memoryId] });
    applyForget({
      runtime: targetRuntime,
      projectRoot: targetRoot,
      request: { memoryIds: [seeded.memoryId] },
      proposalId: forget.proposalId,
    });
    // 4097 filler tombstones sort before the target; the target is row 4098.
    seedFillerControls(targetRuntime, targetRoot, seeded.namespace);

    const restore = planProjectBackupRestoreDetailed({
      runtime: targetRuntime,
      bundleRoot: bundle,
      projectRoot: targetRoot,
    });
    expect(
      restore.proposal.conflicts.some((conflict) => conflict.reasonCode === 'deletion-conflict'),
    ).toBe(true);
    expect(() =>
      applyProjectBackupRestore({
        runtime: targetRuntime,
        bundleRoot: bundle,
        projectRoot: targetRoot,
        proposalId: restore.proposal.proposalId,
      }),
    ).toThrow(/deletion-conflict/);
    expect(documentCount(memoryRoot, seeded.memoryId)).toBe(0);
  });

  test('a legitimate record still restores with a large control table', () => {
    const { runtime, targetRuntime, sourceRoot, targetRoot, root } = syncFixture();
    const seeded = seedStorageFinding(runtime, sourceRoot, { title: 'Legitimate record' });
    const bundle = join(root, 'bundle');
    bundleFromStorage(runtime, sourceRoot, bundle);
    const memoryRoot = bindSyncTarget(targetRuntime, targetRoot, bundle);
    seedFillerControls(targetRuntime, targetRoot, seeded.namespace);

    const restore = planProjectBackupRestoreDetailed({
      runtime: targetRuntime,
      bundleRoot: bundle,
      projectRoot: targetRoot,
    });
    expect(restore.proposal.conflicts).toEqual([]);
    expect(restore.proposal.records[0]?.action).toBe('create');
    const result = applyProjectBackupRestore({
      runtime: targetRuntime,
      bundleRoot: bundle,
      projectRoot: targetRoot,
      proposalId: restore.proposal.proposalId,
    });
    expect(result.status).toBe('complete');
    expect(documentCount(memoryRoot, seeded.memoryId)).toBe(1);
  });

  test('a local document after row 4097 is classified already-present, not create', () => {
    const { runtime, sourceRoot, root } = syncFixture();
    const seeded = seedStorageFinding(runtime, sourceRoot, {
      memoryId: lastMemoryId,
      title: 'Window target',
    });
    const bundle = join(root, 'bundle');
    bundleFromStorage(runtime, sourceRoot, bundle);
    // 4097 filler documents sort before the target; the target is row 4098.
    seedFillerDocuments(runtime, sourceRoot, seeded.namespace);

    const restore = planProjectBackupRestoreDetailed({
      runtime,
      bundleRoot: bundle,
      projectRoot: sourceRoot,
    });
    expect(restore.proposal.conflicts).toEqual([]);
    expect(restore.proposal.records[0]?.action).toBe('already-present');
    const result = applyProjectBackupRestore({
      runtime,
      bundleRoot: bundle,
      projectRoot: sourceRoot,
      proposalId: restore.proposal.proposalId,
    });
    expect(result.status).toBe('complete');
    expect(result.alreadyPresentPaths.length).toBe(1);
  });
});
