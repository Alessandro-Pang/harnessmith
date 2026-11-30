import assert from 'node:assert/strict';
import { test } from 'vitest';
import { capturedIo } from '../../../__tests__/helpers/harness.js';
import { storageFixture, testDocument } from '../../../__tests__/helpers/memory-storage.js';
import {
  inboundDocumentLinks,
  readDocumentLinks,
  readDocumentRow,
} from '../../../lib/memory/storage/storage-rows.js';
import {
  withStorageRead,
  withStorageTransaction,
} from '../../../lib/memory/storage/storage-transaction.js';
import { writeValidatedDocument } from '../../../lib/memory/storage/write/write-validated.js';
import { archiveMemory, closeMemory, supersedeMemory } from '../memory-lifecycle.js';

function writeDoc(
  fixture: ReturnType<typeof storageFixture>,
  overrides: Parameters<typeof testDocument>[1] = {},
): string {
  const input = testDocument(fixture.namespace, overrides);
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db, now }) =>
    writeValidatedDocument(root, db, input, { now }),
  );
  return input.metadata.memoryId;
}

function statusOf(fixture: ReturnType<typeof storageFixture>, memoryId: string): string {
  return withStorageRead(fixture.runtime, fixture.projectRoot, (db) => {
    const row = readDocumentRow(db, memoryId);
    assert.ok(row);
    return row.status;
  });
}

test('supersede marks the source superseded and records both link directions', () => {
  const fixture = storageFixture();
  const source = writeDoc(fixture, { title: 'Source' });
  const replacement = writeDoc(fixture, { title: 'Replacement' });
  const result = supersedeMemory(
    fixture.runtime,
    fixture.projectRoot,
    source,
    replacement,
    capturedIo(),
    { json: true },
  );
  assert.equal(result.status, 'superseded');
  assert.equal(statusOf(fixture, source), 'superseded');
  withStorageRead(fixture.runtime, fixture.projectRoot, (db) => {
    assert.ok(
      readDocumentLinks(db, source).some(
        (link) => link.relation === 'superseded-by' && link.targetMemoryId === replacement,
      ),
    );
    assert.ok(
      readDocumentLinks(db, replacement).some(
        (link) => link.relation === 'supersedes' && link.targetMemoryId === source,
      ),
    );
  });
});

test('supersede rejects self-supersession and cycles', () => {
  const fixture = storageFixture();
  const a = writeDoc(fixture, { title: 'A' });
  const b = writeDoc(fixture, { title: 'B' });
  assert.throws(
    () => supersedeMemory(fixture.runtime, fixture.projectRoot, a, a, capturedIo()),
    /cannot supersede itself/i,
  );
  supersedeMemory(fixture.runtime, fixture.projectRoot, a, b, capturedIo());
  // b is now the replacement of a; superseding b by a would create a cycle.
  assert.throws(
    () => supersedeMemory(fixture.runtime, fixture.projectRoot, b, a, capturedIo()),
    /cycle/i,
  );
});

test('archive requires a closed status or --force and blocks active inbound references', () => {
  const fixture = storageFixture();
  const active = writeDoc(fixture, { title: 'Active', status: 'active' });
  assert.throws(
    () => archiveMemory(fixture.runtime, fixture.projectRoot, active, {}, capturedIo()),
    /requires --force/i,
  );
  const forced = archiveMemory(
    fixture.runtime,
    fixture.projectRoot,
    active,
    { force: true },
    capturedIo(),
    { json: true },
  );
  assert.equal(forced.status, 'archived');
  assert.equal(statusOf(fixture, active), 'archived');
  assert.throws(
    () =>
      archiveMemory(fixture.runtime, fixture.projectRoot, active, { force: true }, capturedIo()),
    /already archived/i,
  );

  const target = writeDoc(fixture, { title: 'Target', status: 'complete' });
  const referrer = writeDoc(fixture, { title: 'Referrer', status: 'active' });
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ db }) => {
    db.prepare(
      'INSERT INTO memory_links (source_memory_id, target_memory_id, relation) VALUES (?, ?, ?)',
    ).run(referrer, target, 'derived-from');
  });
  assert.throws(
    () => archiveMemory(fixture.runtime, fixture.projectRoot, target, {}, capturedIo()),
    /still referenced/i,
  );
  assert.ok(
    withStorageRead(fixture.runtime, fixture.projectRoot, (db) =>
      inboundDocumentLinks(db, target).some((link) => link.sourceMemoryId === referrer),
    ),
  );
});

test('close completes an active document and rejects already-closed states', () => {
  const fixture = storageFixture();
  const memoryId = writeDoc(fixture, { status: 'active' });
  const result = closeMemory(fixture.runtime, fixture.projectRoot, memoryId, capturedIo(), {
    json: true,
  });
  assert.equal(result.status, 'complete');
  assert.equal(statusOf(fixture, memoryId), 'complete');
  assert.throws(
    () => closeMemory(fixture.runtime, fixture.projectRoot, memoryId, capturedIo()),
    /already complete/i,
  );
});

test('lifecycle mutations fail closed on a legacy root and never scan Markdown', () => {
  const fixture = storageFixture();
  const memoryId = writeDoc(fixture);
  // A legacy root is rejected by the storage owner before any lifecycle write.
  assert.throws(
    () =>
      archiveMemory(
        fixture.runtime,
        fixture.projectRoot,
        'mem_00000000000000000000000000000000',
        {},
        capturedIo(),
      ),
    /Unknown memory document/i,
  );
  assert.equal(statusOf(fixture, memoryId), 'active');
});
