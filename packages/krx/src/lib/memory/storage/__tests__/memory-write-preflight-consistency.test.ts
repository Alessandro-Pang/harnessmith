import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import {
  type StorageFixture,
  storageFixture,
  testDocument,
} from '../../../../__tests__/helpers/memory-storage.js';
import { renderBodyDocument } from '../memory-digest.js';
import { recoverStorageOperation } from '../recovery/storage-recover.js';
import { StorageFailureError } from '../storage-errors.js';
import { readDocumentSources } from '../storage-rows.js';
import { withStorageTransaction } from '../storage-transaction.js';
import {
  type DocumentWriteInput,
  type FaultInjector,
  newOperationId,
  SimulatedCrashError,
  writeValidatedDocument,
} from '../write/write-validated.js';

function writeDoc(fixture: StorageFixture, input: DocumentWriteInput, fault?: FaultInjector) {
  return withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db, now }) =>
    writeValidatedDocument(root, db, input, { now, ...(fault === undefined ? {} : { fault }) }),
  );
}

function bodyAbs(fixture: StorageFixture, input: DocumentWriteInput): string {
  return join(fixture.memoryRoot, input.metadata.bodyPath);
}

function updatedInput(input: DocumentWriteInput, body: string): DocumentWriteInput {
  return {
    ...input,
    body,
    metadata: { ...input.metadata, updatedAt: '2026-11-29T02:00:00.000Z' },
  };
}

test('update fails closed when the existing body was tampered with', () => {
  const fixture = storageFixture();
  const input = testDocument(fixture.namespace);
  writeDoc(fixture, input);
  // Manual edit keeps the schema 2 identity but changes the narrative body.
  writeFileSync(
    bodyAbs(fixture, input),
    renderBodyDocument(input.metadata.memoryId, '# 结论\n\nTampered conclusion.\n'),
  );
  assert.throws(
    () => writeDoc(fixture, updatedInput(input, '# 结论\n\nLegitimate update.\n')),
    (error: unknown) => error instanceof StorageFailureError && error.code === 'recovery-required',
  );
  // The tampered scene is preserved, never silently repaired or overwritten.
  assert.match(readFileSync(bodyAbs(fixture, input), 'utf8'), /Tampered conclusion/);
});

test('update fails closed when the existing body is missing', () => {
  const fixture = storageFixture();
  const input = testDocument(fixture.namespace);
  writeDoc(fixture, input);
  rmSync(bodyAbs(fixture, input));
  assert.throws(
    () => writeDoc(fixture, updatedInput(input, '# 结论\n\nLegitimate update.\n')),
    (error: unknown) => error instanceof StorageFailureError && error.code === 'recovery-required',
  );
  assert.equal(existsSync(bodyAbs(fixture, input)), false);
});

test('create fails closed on orphan content instead of taking it over', () => {
  const fixture = storageFixture();
  const input = testDocument(fixture.namespace);
  // Orphan: a canonical body file exists without any memory_documents row.
  mkdirSync(join(fixture.memoryRoot, 'content', fixture.namespace.replace(':', '-')), {
    recursive: true,
  });
  writeFileSync(
    bodyAbs(fixture, input),
    renderBodyDocument(input.metadata.memoryId, '# 结论\n\nOrphan body.\n'),
  );
  assert.throws(
    () => writeDoc(fixture, input),
    (error: unknown) =>
      error instanceof StorageFailureError && error.code === 'storage-inconsistent',
  );
  assert.match(readFileSync(bodyAbs(fixture, input), 'utf8'), /Orphan body/);
  const rows = withStorageTransaction(
    fixture.runtime,
    fixture.projectRoot,
    ({ db }) =>
      db.prepare('SELECT COUNT(*) AS total FROM memory_documents').get() as { total: number },
  );
  assert.equal(rows.total, 0);
});

test('sourceRefs above the 512 budget fail before any mutation', () => {
  const fixture = storageFixture();
  const refs = Array.from({ length: 513 }, (_, index) => `test:ref-${index}`);
  const input = testDocument(fixture.namespace, { sourceRefs: refs });
  assert.throws(
    () => writeDoc(fixture, input),
    (error: unknown) => error instanceof StorageFailureError && /512/.test(error.message),
  );
  assert.equal(existsSync(bodyAbs(fixture, input)), false);
  const documents = withStorageTransaction(
    fixture.runtime,
    fixture.projectRoot,
    ({ db }) =>
      db.prepare('SELECT COUNT(*) AS total FROM memory_documents').get() as { total: number },
  );
  assert.equal(documents.total, 0);
  const atLimit = testDocument(fixture.namespace, { sourceRefs: refs.slice(0, 512) });
  assert.equal(writeDoc(fixture, atLimit).status, 'committed');
});

test('reading more than 512 stored source refs fails closed instead of truncating', () => {
  const fixture = storageFixture();
  const input = testDocument(fixture.namespace);
  writeDoc(fixture, input);
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ db }) => {
    const insert = db.prepare(
      'INSERT INTO memory_sources (memory_id, source_ref, source_project) VALUES (?, ?, NULL)',
    );
    for (let index = 0; index < 513; index += 1) {
      insert.run(input.metadata.memoryId, `tampered:ref-${String(index).padStart(4, '0')}`);
    }
  });
  assert.throws(
    () =>
      withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ db }) =>
        readDocumentSources(db, input.metadata.memoryId),
      ),
    (error: unknown) => error instanceof StorageFailureError && /512/.test(error.message),
  );
});

test('staging I/O failure before journal registration cleans up and leaves no residue', () => {
  const fixture = storageFixture();
  const input = testDocument(fixture.namespace);
  const operationId = newOperationId();
  const failBeforeJournal: FaultInjector = {
    inject(at) {
      if (at === 'before-journal') throw new Error('injected staging I/O failure');
    },
  };
  assert.throws(
    () => writeDoc(fixture, { ...input, operationId }, failBeforeJournal),
    /injected staging I\/O failure/,
  );
  assert.equal(existsSync(join(fixture.memoryRoot, 'staging', `${operationId}.md`)), false);
  assert.equal(
    existsSync(join(fixture.memoryRoot, 'recovery', `${operationId}.preimage.md`)),
    false,
  );
  const operations = withStorageTransaction(
    fixture.runtime,
    fixture.projectRoot,
    ({ db }) =>
      db.prepare('SELECT COUNT(*) AS total FROM storage_operations').get() as { total: number },
  );
  assert.equal(operations.total, 0);
  // The store stays writable after the cleaned-up failure.
  assert.equal(writeDoc(fixture, testDocument(fixture.namespace)).status, 'committed');
});

test('crash before journal registration leaves no residue and keeps the store writable', () => {
  const fixture = storageFixture();
  const input = testDocument(fixture.namespace);
  const operationId = newOperationId();
  const crashBeforeJournal: FaultInjector = {
    inject(at) {
      if (at === 'before-journal') throw new SimulatedCrashError('before-journal');
    },
  };
  assert.throws(
    () => writeDoc(fixture, { ...input, operationId }, crashBeforeJournal),
    SimulatedCrashError,
  );
  // Journal-first persistence: before registration nothing was written, so
  // the crash scene is empty and the store stays writable.
  assert.equal(existsSync(join(fixture.memoryRoot, 'staging', `${operationId}.md`)), false);
  assert.equal(
    existsSync(join(fixture.memoryRoot, 'recovery', `${operationId}.preimage.md`)),
    false,
  );
  assert.equal(writeDoc(fixture, testDocument(fixture.namespace)).status, 'committed');
});

test('occupied staging path fails closed and the foreign content is retained', () => {
  const fixture = storageFixture();
  const input = testDocument(fixture.namespace);
  const operationId = newOperationId();
  const stagingPath = join(fixture.memoryRoot, 'staging', `${operationId}.md`);
  // A directory occupies the exact staging target: atomicWrite cannot succeed.
  mkdirSync(stagingPath, { recursive: true });
  writeFileSync(join(stagingPath, 'foreign.txt'), 'keep me');
  assert.throws(() => writeDoc(fixture, { ...input, operationId }));
  assert.equal(readFileSync(join(stagingPath, 'foreign.txt'), 'utf8'), 'keep me');
  assert.throws(
    () => writeDoc(fixture, testDocument(fixture.namespace)),
    (error: unknown) => error instanceof StorageFailureError && error.code === 'recovery-required',
  );
});

test('unregistered recovery residue also blocks writes', () => {
  const fixture = storageFixture();
  const operationId = newOperationId();
  writeFileSync(
    join(fixture.memoryRoot, 'recovery', `${operationId}.preimage.md`),
    renderBodyDocument('mem_0123456789abcdef0123456789abcdef', 'residue'),
  );
  assert.throws(
    () => writeDoc(fixture, testDocument(fixture.namespace)),
    (error: unknown) => error instanceof StorageFailureError && error.code === 'recovery-required',
  );
});

test('pre-image capture failure keeps the original body and stays explicitly recoverable', () => {
  const fixture = storageFixture();
  const input = testDocument(fixture.namespace);
  writeDoc(fixture, input);
  const operationId = newOperationId();
  const failAtPreimage: FaultInjector = {
    inject(at) {
      if (at === 'after-staging') throw new Error('injected pre-image failure');
    },
  };
  const update = updatedInput(input, '# 结论\n\nUpdated conclusion.\n');
  assert.throws(
    () => writeDoc(fixture, { ...update, operationId }, failAtPreimage),
    (error: unknown) => error instanceof StorageFailureError && error.code === 'recovery-required',
  );
  assert.equal(existsSync(join(fixture.memoryRoot, 'staging', `${operationId}.md`)), false);
  // The original body is untouched.
  assert.equal(
    readFileSync(bodyAbs(fixture, input), 'utf8'),
    renderBodyDocument(input.metadata.memoryId, input.body),
  );
  // The registered operation stays pending until explicit recovery completes it.
  const recovered = withStorageTransaction(
    fixture.runtime,
    fixture.projectRoot,
    ({ root, db, now }) => recoverStorageOperation(root, db, operationId, now),
  );
  assert.equal(recovered.status, 'recovered');
  assert.equal(recovered.reasonCode, 'recovered-pre-image');
  assert.equal(writeDoc(fixture, update).status, 'committed');
});
