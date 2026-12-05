import assert from 'node:assert/strict';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import { capturedIo } from '../../../__tests__/helpers/harness.js';
import {
  bulkSeedDocuments,
  storageFixture,
  testDocument,
} from '../../../__tests__/helpers/memory-storage.js';
import { bootstrapProject } from '../../../commands/bootstrap/bootstrap.js';
import { renderBodyDocument } from '../../memory/storage/memory-digest.js';
import { withStorageTransaction } from '../../memory/storage/storage-transaction.js';
import { writeValidatedDocument } from '../../memory/storage/write/write-validated.js';

function seed(fixture: ReturnType<typeof storageFixture>) {
  const input = testDocument(fixture.namespace, { title: 'Bootstrap finding' });
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db, now }) =>
    writeValidatedDocument(root, db, input, { now }),
  );
  return input;
}

test('bootstrap reports a consistent managed store as valid and recommends the document', () => {
  const fixture = storageFixture();
  const input = seed(fixture);
  const report = bootstrapProject(
    fixture.runtime,
    fixture.projectRoot,
    { detail: 'full', json: true },
    capturedIo(),
  );
  assert.equal(report.memory.state, 'valid');
  assert.ok(report.memory.metadata.some((doc) => doc.path === input.metadata.bodyPath));
  assert.ok(
    report.memoryRecommendations.some((rec) => rec.reference.includes(input.metadata.memoryId)),
  );
});

test('bootstrap fails closed and stops recommending a document whose body is missing', () => {
  const fixture = storageFixture();
  const input = seed(fixture);
  rmSync(join(fixture.memoryRoot, input.metadata.bodyPath));
  const report = bootstrapProject(
    fixture.runtime,
    fixture.projectRoot,
    { detail: 'full', json: true },
    capturedIo(),
  );
  assert.equal(report.memory.state, 'invalid');
  assert.ok(report.reasons.some((reason) => /consistency/i.test(reason)));
  assert.equal(
    report.memory.metadata.some((doc) => doc.path === input.metadata.bodyPath),
    false,
  );
  assert.equal(
    report.memoryRecommendations.some((rec) => rec.reference.includes(input.metadata.memoryId)),
    false,
  );
});

test('bootstrap fails closed on body digest drift even though the layout stays managed', () => {
  const fixture = storageFixture();
  const input = seed(fixture);
  writeFileSync(
    join(fixture.memoryRoot, input.metadata.bodyPath),
    renderBodyDocument(input.metadata.memoryId, '# tampered\n'),
    { mode: 0o600 },
  );
  const report = bootstrapProject(
    fixture.runtime,
    fixture.projectRoot,
    { detail: 'full', json: true },
    capturedIo(),
  );
  assert.equal(report.memory.state, 'invalid');
  assert.equal(
    report.memoryRecommendations.some((rec) => rec.reference.includes(input.metadata.memoryId)),
    false,
  );
});

/**
 * 257 documents: the last one in memory_id order (index 256) sits beyond the
 * first 256-row consistency page. Two active documents keep the Core projection
 * small; the rest are archived but must still be covered by the consistency
 * check. The last-page active document is also the most recently updated so it
 * falls inside the 64-row bootstrap metadata window (updated_at DESC).
 */
function seedBeyondOnePage(fixture: ReturnType<typeof storageFixture>) {
  return bulkSeedDocuments(fixture, 257, (index) => {
    if (index === 256) return { status: 'active', updatedAt: '2026-11-30T00:00:00.000Z' };
    if (index === 0) return { status: 'active' };
    return { status: 'archived' };
  });
}

test('bootstrap fails closed and stops recommending a last-page document whose body is missing', () => {
  const fixture = storageFixture();
  const inputs = seedBeyondOnePage(fixture);
  const first = inputs[0];
  const last = inputs[256];
  assert.ok(first);
  assert.ok(last);
  rmSync(join(fixture.memoryRoot, last.metadata.bodyPath));
  const report = bootstrapProject(
    fixture.runtime,
    fixture.projectRoot,
    { detail: 'full', json: true },
    capturedIo(),
  );
  assert.equal(report.memory.state, 'invalid');
  assert.ok(report.reasons.some((reason) => /consistency/i.test(reason)));
  assert.equal(
    report.memoryRecommendations.some((rec) => rec.reference.includes(last.metadata.memoryId)),
    false,
  );
  // The examined, consistent active document keeps its recommendation.
  assert.ok(
    report.memoryRecommendations.some((rec) => rec.reference.includes(first.metadata.memoryId)),
  );
});

test('bootstrap stays valid and recommends an active document beyond the first page', () => {
  const fixture = storageFixture();
  const inputs = seedBeyondOnePage(fixture);
  const last = inputs[256];
  assert.ok(last);
  const report = bootstrapProject(
    fixture.runtime,
    fixture.projectRoot,
    { detail: 'full', json: true },
    capturedIo(),
  );
  assert.equal(report.memory.state, 'valid');
  assert.ok(
    report.memoryRecommendations.some((rec) => rec.reference.includes(last.metadata.memoryId)),
  );
});

test('bootstrap reports an exhausted consistency budget as inconclusive, never valid', {
  timeout: 120_000,
}, () => {
  const fixture = storageFixture();
  bulkSeedDocuments(fixture, 10_001, (index) =>
    index === 0 ? { status: 'active' } : { status: 'archived' },
  );
  const report = bootstrapProject(
    fixture.runtime,
    fixture.projectRoot,
    { detail: 'full', json: true },
    capturedIo(),
  );
  assert.equal(report.memory.state, 'inconclusive');
  assert.ok(
    report.reasons.some((reason) => /consistency budget exhausted: 10000\/10001/i.test(reason)),
  );
  // Unexamined documents are never recommended.
  assert.deepEqual(report.memory.metadata, []);
  assert.deepEqual(report.memoryRecommendations, []);
});
