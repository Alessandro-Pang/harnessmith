import assert from 'node:assert/strict';
import { test } from 'vitest';
import type { StorageFixture } from '../../../../__tests__/helpers/memory-storage.js';
import { storageFixture, testDocument } from '../../../../__tests__/helpers/memory-storage.js';
import { sha256Text } from '../canonical-json.js';
import { conclusionSemanticDigest } from '../memory-digest.js';
import { newMemoryId } from '../memory-identity.js';
import { queryDocumentRows } from '../storage-query.js';
import { upsertDocumentRow } from '../storage-rows.js';
import { withStorageTransaction } from '../storage-transaction.js';

function seedRow(
  fixture: StorageFixture,
  conclusion: string,
  updatedAt: string,
): { memoryId: string; digest: string } {
  const memoryId = newMemoryId();
  const digest = conclusionSemanticDigest('finding', conclusion);
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ db }) => {
    const base = testDocument(fixture.namespace, {
      memoryId,
      updatedAt,
      semanticDigest: digest,
    }).metadata;
    upsertDocumentRow(db, { ...base, revision: 1, contentDigest: sha256Text(memoryId) });
  });
  return { memoryId, digest };
}

test('semanticDigest filter is pushed into SQL and finds an older row beyond the newest-256 window', () => {
  const fixture = storageFixture();
  const target = seedRow(fixture, 'Older matching conclusion.', '2026-01-01T00:00:00.000Z');
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ db }) => {
    for (let i = 0; i < 260; i += 1) {
      const memoryId = newMemoryId();
      const base = testDocument(fixture.namespace, {
        memoryId,
        updatedAt: '2027-01-01T00:00:00.000Z',
        semanticDigest: conclusionSemanticDigest('finding', `Newer conclusion ${i}`),
      }).metadata;
      upsertDocumentRow(db, { ...base, revision: 1, contentDigest: sha256Text(memoryId) });
    }
  });

  const matched = withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ db }) =>
    queryDocumentRows(db, {
      namespaces: [fixture.namespace],
      semanticDigest: target.digest,
      limit: 2,
    }),
  );
  assert.equal(matched.length, 1);
  assert.equal(matched[0]?.memory_id, target.memoryId);

  // Without the pushed-down digest the bounded newest window misses the older row.
  const window = withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ db }) =>
    queryDocumentRows(db, { namespaces: [fixture.namespace], limit: 256 }),
  );
  assert.equal(window.length, 256);
  assert.ok(!window.some((row) => row.memory_id === target.memoryId));
});

test('semanticDigest filter with limit 2 surfaces ambiguous duplicate identities', () => {
  const fixture = storageFixture();
  const first = seedRow(fixture, 'Ambiguous conclusion.', '2026-01-01T00:00:00.000Z');
  seedRow(fixture, 'Ambiguous conclusion.', '2026-02-01T00:00:00.000Z');
  const matched = withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ db }) =>
    queryDocumentRows(db, {
      namespaces: [fixture.namespace],
      semanticDigest: first.digest,
      limit: 2,
    }),
  );
  assert.equal(matched.length, 2, 'limit 2 is enough to detect ambiguity');
});

test('omitting semanticDigest keeps the existing namespace/disclosure query behavior', () => {
  const fixture = storageFixture();
  seedRow(fixture, 'Plain conclusion.', '2026-01-01T00:00:00.000Z');
  const rows = withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ db }) =>
    queryDocumentRows(db, { namespaces: [fixture.namespace] }),
  );
  assert.equal(rows.length, 1);
});
