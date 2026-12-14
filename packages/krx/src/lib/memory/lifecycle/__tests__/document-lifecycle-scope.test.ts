import assert from 'node:assert/strict';
import { test } from 'vitest';
import {
  globalStorageFixture,
  storageFixture,
  testDocument,
} from '../../../../__tests__/helpers/memory-storage.js';
import { readDocumentRow } from '../../storage/storage-rows.js';
import { withStorageTransaction } from '../../storage/storage-transaction.js';
import { writeValidatedDocument } from '../../storage/write/write-validated.js';
import { closeDocument, supersedeDocument } from '../document-lifecycle.js';

const quietIo = { log() {}, error() {} };

test('supersede requires an active replacement', () => {
  const fixture = storageFixture();
  const source = testDocument(fixture.namespace, { title: 'Source' });
  const proposed = testDocument(fixture.namespace, { title: 'Proposed', status: 'proposed' });
  const archived = testDocument(fixture.namespace, { title: 'Archived', status: 'archived' });
  const active = testDocument(fixture.namespace, { title: 'Active' });
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db, now }) => {
    for (const input of [source, proposed, archived, active]) {
      writeValidatedDocument(root, db, input, { now });
    }
  });

  for (const replacement of [proposed, archived]) {
    assert.throws(
      () =>
        supersedeDocument(
          fixture.runtime,
          fixture.projectRoot,
          source.metadata.memoryId,
          replacement.metadata.memoryId,
          quietIo,
        ),
      /active replacement/u,
    );
  }
  const status = withStorageTransaction(
    fixture.runtime,
    fixture.projectRoot,
    ({ db }) => readDocumentRow(db, source.metadata.memoryId)?.status,
  );
  assert.equal(status, 'active');

  const result = supersedeDocument(
    fixture.runtime,
    fixture.projectRoot,
    source.metadata.memoryId,
    active.metadata.memoryId,
    quietIo,
  );
  assert.equal(result.status, 'superseded');
});

test('a lifecycle mutation never crosses the resolved namespace', () => {
  const fixture = globalStorageFixture();
  const priv = testDocument('global', { title: 'Private' });
  const shared = {
    ...testDocument('global:shared', { title: 'Shared', disclosure: 'shared' }),
    writer: 'global-shared' as const,
  };
  withStorageTransaction(fixture.runtime, 'global', ({ root, db, now }) => {
    writeValidatedDocument(root, db, priv, { now });
    writeValidatedDocument(root, db, shared, { now });
  });

  // `shared` is a read filter over the global root, never access to every row in it.
  assert.throws(
    () => closeDocument(fixture.runtime, 'shared', priv.metadata.memoryId, quietIo),
    /outside the resolved/u,
  );
  assert.throws(
    () => closeDocument(fixture.runtime, 'global', shared.metadata.memoryId, quietIo),
    /outside the resolved/u,
  );

  const result = closeDocument(fixture.runtime, 'global', priv.metadata.memoryId, quietIo);
  assert.equal(result.status, 'complete');
});
