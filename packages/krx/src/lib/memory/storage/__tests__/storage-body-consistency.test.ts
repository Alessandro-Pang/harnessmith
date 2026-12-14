import assert from 'node:assert/strict';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import { bulkSeedDocuments, storageFixture } from '../../../../__tests__/helpers/memory-storage.js';
import { renderBodyDocument } from '../memory-digest.js';
import { storageBodyConsistency } from '../storage-body.js';
import { withStorageDb } from '../storage-db.js';

/**
 * The aggregate DB↔body consistency check must cover the whole store through
 * bounded keyset pages, not just the first 256 rows. A store with 257 documents
 * whose last body is missing must be reported inconsistent; an exhausted row
 * budget must be disclosed as incomplete, never as a healthy full check.
 */
function consistencyOf(fixture: ReturnType<typeof storageFixture>, rowBudget?: number) {
  return withStorageDb(
    fixture.memoryRoot,
    (db) =>
      storageBodyConsistency(db, fixture.memoryRoot, {
        ...(rowBudget === undefined ? {} : { rowBudget }),
      }),
    { readOnly: true },
  );
}

test('an empty store is a complete check with zero examined rows', () => {
  const fixture = storageFixture();
  const result = consistencyOf(fixture);
  assert.deepEqual(result, {
    issues: [],
    inconsistentMemoryIds: [],
    examined: 0,
    total: 0,
    complete: true,
    bytesRead: 0,
    byteBudgetExhausted: false,
  });
});

test('a missing body beyond the first 256 rows is still detected (257 documents)', () => {
  const fixture = storageFixture();
  const inputs = bulkSeedDocuments(fixture, 257);
  const last = inputs[256];
  assert.ok(last);
  rmSync(join(fixture.memoryRoot, last.metadata.bodyPath));
  const result = consistencyOf(fixture);
  assert.equal(result.total, 257);
  assert.equal(result.examined, 257);
  assert.equal(result.complete, true);
  assert.deepEqual(result.inconsistentMemoryIds, [last.metadata.memoryId]);
  assert.ok(result.issues.some((issue) => issue.includes('Missing memory body')));
});

test('digest drift beyond the first 256 rows is still detected (257 documents)', () => {
  const fixture = storageFixture();
  const inputs = bulkSeedDocuments(fixture, 257);
  const last = inputs[256];
  assert.ok(last);
  writeFileSync(
    join(fixture.memoryRoot, last.metadata.bodyPath),
    renderBodyDocument(last.metadata.memoryId, '# tampered\n'),
    { mode: 0o600 },
  );
  const result = consistencyOf(fixture);
  assert.equal(result.examined, 257);
  assert.equal(result.complete, true);
  assert.deepEqual(result.inconsistentMemoryIds, [last.metadata.memoryId]);
  assert.ok(result.issues.some((issue) => issue.includes('contentDigest mismatch')));
});

test('a healthy store larger than one page stays a complete, issue-free check', () => {
  const fixture = storageFixture();
  bulkSeedDocuments(fixture, 257);
  const result = consistencyOf(fixture);
  assert.equal(result.total, 257);
  assert.equal(result.examined, 257);
  assert.equal(result.complete, true);
  assert.deepEqual(result.issues, []);
  assert.deepEqual(result.inconsistentMemoryIds, []);
});

test('exactly one full page (256 documents) is a complete check', () => {
  const fixture = storageFixture();
  bulkSeedDocuments(fixture, 256);
  const result = consistencyOf(fixture);
  assert.equal(result.examined, 256);
  assert.equal(result.total, 256);
  assert.equal(result.complete, true);
  assert.deepEqual(result.issues, []);
});

test('an exhausted row budget reports examined/total and complete:false, not fake health', () => {
  const fixture = storageFixture();
  bulkSeedDocuments(fixture, 5);
  const result = consistencyOf(fixture, 2);
  assert.equal(result.examined, 2);
  assert.equal(result.total, 5);
  assert.equal(result.complete, false);
  assert.deepEqual(result.issues, []);
  assert.deepEqual(result.inconsistentMemoryIds, []);
});

test('a zero row budget examines nothing and stays incomplete on a non-empty store', () => {
  const fixture = storageFixture();
  bulkSeedDocuments(fixture, 1);
  const result = consistencyOf(fixture, 0);
  assert.equal(result.examined, 0);
  assert.equal(result.total, 1);
  assert.equal(result.complete, false);
});
