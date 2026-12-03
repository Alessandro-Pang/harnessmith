import assert from 'node:assert/strict';
import { test } from 'vitest';
import { storageFixture, testDocument } from '../../../../__tests__/helpers/memory-storage.js';
import {
  coreUnreachableDocuments,
  rebuildCoreProjection,
  staleCoreEntries,
} from '../core-projection.js';
import { documentContentDigest } from '../memory-digest.js';
import { withImmediateTransaction } from '../storage-db.js';
import { StorageFailureError } from '../storage-errors.js';
import { upsertDocumentRow } from '../storage-rows.js';
import { withStorageTransaction } from '../storage-transaction.js';
import { writeValidatedDocument } from '../write/write-validated.js';

function seedRows(fixture: ReturnType<typeof storageFixture>, count: number): void {
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ db, now }) => {
    withImmediateTransaction(db, () => {
      for (let index = 0; index < count; index += 1) {
        const input = testDocument(fixture.namespace, { title: `Seed ${index}` });
        upsertDocumentRow(db, {
          ...input.metadata,
          revision: 1,
          contentDigest: documentContentDigest({ ...input.metadata, revision: 1 }, input.body),
        });
      }
      rebuildCoreProjection(db, now);
    });
  });
}

function seedRowsWithoutCore(fixture: ReturnType<typeof storageFixture>, count: number): void {
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ db }) => {
    withImmediateTransaction(db, () => {
      for (let index = 0; index < count; index += 1) {
        const input = testDocument(fixture.namespace, { title: `Seed ${index}` });
        upsertDocumentRow(db, {
          ...input.metadata,
          revision: 1,
          contentDigest: documentContentDigest({ ...input.metadata, revision: 1 }, input.body),
        });
      }
    });
  });
}

function coreCount(fixture: ReturnType<typeof storageFixture>): number {
  return withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ db }) => {
    const row = db.prepare('SELECT COUNT(*) AS total FROM core_entries').get() as {
      total: number;
    };
    return row.total;
  });
}

test('4097 active documents stay fully core-reachable after rebuild', () => {
  const fixture = storageFixture();
  seedRows(fixture, 4097);
  assert.equal(coreCount(fixture), 4097);
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ db }) => {
    assert.deepEqual(coreUnreachableDocuments(db), []);
  });
});

test('10000 active documents rebuild completely within the bounded budget', () => {
  const fixture = storageFixture();
  seedRows(fixture, 10_000);
  assert.equal(coreCount(fixture), 10_000);
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ db }) => {
    assert.deepEqual(coreUnreachableDocuments(db), []);
  });
});

test('above the Core budget the write fails before commit and rolls back', () => {
  const fixture = storageFixture();
  seedRows(fixture, 10_000);
  const input = testDocument(fixture.namespace, { title: 'Over budget' });
  const outcome = withStorageTransaction(
    fixture.runtime,
    fixture.projectRoot,
    ({ root, db, now }) => writeValidatedDocument(root, db, input, { now }),
  );
  assert.equal(outcome.status, 'rolled-back');
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ db }) => {
    const row = db
      .prepare('SELECT COUNT(*) AS total FROM memory_documents WHERE memory_id = ?')
      .get(input.metadata.memoryId) as { total: number };
    assert.equal(row.total, 0);
    const documents = db.prepare('SELECT COUNT(*) AS total FROM memory_documents').get() as {
      total: number;
    };
    assert.equal(documents.total, 10_000);
  });
});

test('direct rebuild above the budget fails closed with a structured error', () => {
  const fixture = storageFixture();
  seedRows(fixture, 10_000);
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ db, now }) => {
    const input = testDocument(fixture.namespace, { title: 'Over budget direct' });
    upsertDocumentRow(db, {
      ...input.metadata,
      revision: 1,
      contentDigest: documentContentDigest({ ...input.metadata, revision: 1 }, input.body),
    });
    assert.throws(
      () => rebuildCoreProjection(db, now),
      (error: unknown) =>
        error instanceof StorageFailureError && /10000|10_000/.test(error.message),
    );
  });
});

test('257 unreachable active documents are all reported, never silently capped', () => {
  const fixture = storageFixture();
  seedRowsWithoutCore(fixture, 257);
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ db }) => {
    const unreachable = coreUnreachableDocuments(db);
    assert.equal(unreachable.length, 257);
    assert.equal(new Set(unreachable).size, 257);
  });
});

test('257 stale core entries are all reported after their documents archive', () => {
  const fixture = storageFixture();
  seedRows(fixture, 257);
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ db }) => {
    db.prepare("UPDATE memory_documents SET status = 'archived'").run();
    const stale = staleCoreEntries(db);
    assert.equal(stale.length, 257);
    assert.equal(new Set(stale).size, 257);
  });
});

test('post-commit check covers Core reachability of the written document', () => {
  const fixture = storageFixture();
  const input = testDocument(fixture.namespace);
  const outcome = withStorageTransaction(
    fixture.runtime,
    fixture.projectRoot,
    ({ root, db, now }) =>
      writeValidatedDocument(root, db, input, {
        now,
        fault: {
          inject(at) {
            // A projection defect lands after the metadata commit: the
            // post-commit check must catch the unreachable document.
            if (at === 'after-metadata-commit') {
              db.prepare('DELETE FROM core_entries WHERE memory_id = ?').run(
                input.metadata.memoryId,
              );
            }
          },
        },
      }),
  );
  assert.equal(outcome.status, 'committed-but-check-failed');
  assert.equal(outcome.reasonCode, 'committed-but-check-failed');
});
