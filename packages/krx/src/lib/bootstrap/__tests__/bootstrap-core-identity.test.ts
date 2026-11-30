import assert from 'node:assert/strict';
import { test } from 'vitest';
import { storageFixture, testDocument } from '../../../__tests__/helpers/memory-storage.js';
import { projectMemorySnapshot } from '../../memory/project/project-memory-snapshot.js';
import { withStorageTransaction } from '../../memory/storage/storage-transaction.js';
import { writeValidatedDocument } from '../../memory/storage/write/write-validated.js';
import { projectSnapshot } from '../../workspace/project-snapshot.js';
import { bootstrapMetadataLimit, readBootstrapMemory } from '../bootstrap-memory.js';
import { recommendedBootstrapReads } from '../bootstrap-recommendations.js';

/**
 * Core recommendations must not depend on the bounded metadata slice: a
 * blocked/active Core entry whose document sorts outside the first 64 metadata
 * rows still carries its identity and must be recommended.
 */

test('a blocked Core entry beyond the 64-row metadata slice is still recommended', () => {
  const fixture = storageFixture();
  const blocked = testDocument(fixture.namespace, {
    status: 'blocked',
    title: 'Blocked beyond the slice',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  });
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db, now }) => {
    for (let index = 0; index < bootstrapMetadataLimit + 1; index += 1) {
      writeValidatedDocument(
        root,
        db,
        testDocument(fixture.namespace, { title: `Recent ${index}` }),
        { now },
      );
    }
    writeValidatedDocument(root, db, blocked, { now });
  });
  const snapshot = projectSnapshot(fixture.projectRoot, {
    runtime: fixture.runtime,
    memorySnapshot: projectMemorySnapshot,
  });
  const reasons: string[] = [];
  const read = readBootstrapMemory(fixture.runtime, snapshot, reasons);
  assert.equal(read.state, 'valid');
  assert.equal(read.discoveredMetadata, bootstrapMetadataLimit + 2);
  assert.equal(read.metadata.length, bootstrapMetadataLimit);
  const blockedReference = `memory:${blocked.metadata.bodyPath.replace(/\.md$/, '')}`;
  assert.ok(read.core?.references.includes(blockedReference));
  // The metadata slice really excludes the blocked document (older updated_at).
  assert.ok(
    !read.metadata.some(
      (entry) => `memory:${entry.path.replace(/\.md$/, '')}` === blockedReference,
    ),
  );

  const report = recommendedBootstrapReads(snapshot.memory.root, read, reasons, 8);
  const recommendation = report.recommendations.find(
    ({ reference }) => reference === blockedReference,
  );
  assert.ok(recommendation, 'blocked Core entry must survive the metadata slice');
  assert.deepEqual(recommendation.reasonCodes, ['core-blocked']);
  assert.equal(recommendation.status, 'blocked');
  // Blocked recovery context outranks the recent active entries.
  assert.equal(report.recommendations[0]?.reference, blockedReference);
});

test('Core identity carries fact semantics for entries outside the metadata slice', () => {
  const fixture = storageFixture();
  const stale = testDocument(fixture.namespace, {
    title: 'Current state beyond the slice',
    factClass: 'current-state',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  });
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db, now }) => {
    for (let index = 0; index < bootstrapMetadataLimit + 1; index += 1) {
      writeValidatedDocument(
        root,
        db,
        testDocument(fixture.namespace, { title: `Recent ${index}` }),
        { now },
      );
    }
    writeValidatedDocument(root, db, stale, { now });
  });
  const snapshot = projectSnapshot(fixture.projectRoot, {
    runtime: fixture.runtime,
    memorySnapshot: projectMemorySnapshot,
  });
  const read = readBootstrapMemory(fixture.runtime, snapshot, []);
  const reference = `memory:${stale.metadata.bodyPath.replace(/\.md$/, '')}`;
  // Limit above the candidate count: this test isolates identity semantics,
  // not the recommendation ranking cap.
  const report = recommendedBootstrapReads(snapshot.memory.root, read, [], 128);
  const recommendation = report.recommendations.find(({ reference: ref }) => ref === reference);
  assert.ok(recommendation);
  assert.equal(recommendation.requiresReverification, true);
});
