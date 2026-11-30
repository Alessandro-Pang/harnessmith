import assert from 'node:assert/strict';
import { test } from 'vitest';
import { storageFixture, testDocument } from '../../../../__tests__/helpers/memory-storage.js';
import { rebuildCoreProjection } from '../core-projection.js';
import { StorageFailureError } from '../storage-errors.js';
import { withStorageTransaction } from '../storage-transaction.js';
import { writeValidatedDocument } from '../write/write-validated.js';

function deleteCoreEntry(fixture: ReturnType<typeof storageFixture>, memoryId: string): void {
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ db }) => {
    db.prepare('DELETE FROM core_entries WHERE memory_id = ?').run(memoryId);
  });
}

test('unchanged write fails closed when an active document lost Core reachability', () => {
  const fixture = storageFixture();
  const input = testDocument(fixture.namespace);
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db, now }) => {
    writeValidatedDocument(root, db, input, { now });
  });
  deleteCoreEntry(fixture, input.metadata.memoryId);
  assert.throws(
    () =>
      withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db, now }) =>
        writeValidatedDocument(root, db, input, { now }),
      ),
    (error: unknown) =>
      error instanceof StorageFailureError &&
      error.code === 'recovery-required' &&
      /core-reachable/.test(error.message),
  );
});

test('unchanged write fails closed when a blocked document lost Core reachability', () => {
  const fixture = storageFixture();
  const input = testDocument(fixture.namespace, { status: 'blocked' });
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db, now }) => {
    writeValidatedDocument(root, db, input, { now });
  });
  deleteCoreEntry(fixture, input.metadata.memoryId);
  assert.throws(
    () =>
      withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db, now }) =>
        writeValidatedDocument(root, db, input, { now }),
      ),
    (error: unknown) => error instanceof StorageFailureError && error.code === 'recovery-required',
  );
});

test('unchanged write succeeds again once the Core projection is rebuilt', () => {
  const fixture = storageFixture();
  const input = testDocument(fixture.namespace);
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db, now }) => {
    writeValidatedDocument(root, db, input, { now });
  });
  deleteCoreEntry(fixture, input.metadata.memoryId);
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ db, now }) => {
    rebuildCoreProjection(db, now);
  });
  const outcome = withStorageTransaction(
    fixture.runtime,
    fixture.projectRoot,
    ({ root, db, now }) => writeValidatedDocument(root, db, input, { now }),
  );
  assert.equal(outcome.status, 'committed');
  assert.equal(outcome.action, 'unchanged');
  assert.equal(outcome.reasonCode, 'unchanged-existing-memory');
});

test('unchanged write for a non-active document does not require Core reachability', () => {
  const fixture = storageFixture();
  const input = testDocument(fixture.namespace, { status: 'superseded' });
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db, now }) => {
    writeValidatedDocument(root, db, input, { now });
  });
  const outcome = withStorageTransaction(
    fixture.runtime,
    fixture.projectRoot,
    ({ root, db, now }) => writeValidatedDocument(root, db, input, { now }),
  );
  assert.equal(outcome.status, 'committed');
  assert.equal(outcome.action, 'unchanged');
});
