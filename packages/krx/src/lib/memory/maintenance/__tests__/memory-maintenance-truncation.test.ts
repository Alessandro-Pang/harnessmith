import assert from 'node:assert/strict';
import { test } from 'vitest';
import { storageFixture, testDocument } from '../../../../__tests__/helpers/memory-storage.js';
import { workflowRelationsForScope } from '../../../workflow/workflow-relations.js';
import { documentContentDigest } from '../../storage/memory-digest.js';
import { withImmediateTransaction } from '../../storage/storage-db.js';
import { upsertDocumentRow } from '../../storage/storage-rows.js';
import { withStorageTransaction } from '../../storage/storage-transaction.js';
import { memoryMaintenanceReport } from '../memory-maintenance.js';
import { sourceMaintenanceReport } from '../memory-source-maintenance.js';

const lastSortedId = 'mem_ffffffffffffffffffffffffffffffff';

function seed(
  fixture: ReturnType<typeof storageFixture>,
  count: number,
  extra?: { memoryId: string; expiresAt: string },
): void {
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
      if (extra) {
        const input = testDocument(fixture.namespace, {
          memoryId: extra.memoryId,
          kind: 'working',
          title: 'Expired drift',
          expiresAt: extra.expiresAt,
        });
        upsertDocumentRow(db, {
          ...input.metadata,
          revision: 1,
          contentDigest: documentContentDigest({ ...input.metadata, revision: 1 }, input.body),
        });
      }
    });
  });
}

function report(fixture: ReturnType<typeof storageFixture>) {
  return memoryMaintenanceReport(fixture.runtime, fixture.projectRoot, {
    today: '2026-11-30',
    readRelations: workflowRelationsForScope,
  });
}

test('257th document drift is examined and the scan stays honest', () => {
  const fixture = storageFixture();
  seed(fixture, 256, { memoryId: lastSortedId, expiresAt: '2026-01-01' });
  const result = report(fixture);
  assert.equal(result.totalDocuments, 257);
  assert.equal(result.scan.documentsExamined, 257);
  assert.equal(result.scan.status, 'complete');
  assert.ok(result.expiredWorking.includes(lastSortedId));
  // Source verification keeps its bounded window but must report truncation.
  assert.equal(result.sourceVerification.totalDocuments, 257);
  assert.equal(result.sourceVerification.truncated, true);
});

test('source maintenance reports true totals and truncation at the row limit', () => {
  const fixture = storageFixture();
  seed(fixture, 257);
  const result = withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ db, scope }) =>
    sourceMaintenanceReport({
      stateRoot: fixture.runtime.stateRoot,
      root: fixture.memoryRoot,
      db,
      namespace: scope.namespace,
      identity: { projectId: scope.context.projectId, workspaceId: scope.context.workspaceId },
      projectRoot: fixture.projectRoot,
    }),
  );
  assert.equal(result.totalDocuments, 257);
  assert.equal(result.assessed, 256);
  assert.equal(result.truncated, true);
});

test('257 unreachable documents surface fully and the scan stays complete', () => {
  const fixture = storageFixture();
  // The seed helper never rebuilds Core: every active document is unreachable.
  seed(fixture, 257);
  const result = report(fixture);
  assert.equal(result.totalDocuments, 257);
  assert.equal(result.scan.status, 'complete');
  assert.equal(result.unindexed.length, 257);
  assert.equal(new Set(result.unindexed).size, 257);
  assert.equal(
    result.candidates.filter((candidate) => candidate.reasonCode === 'core-unreachable').length,
    257,
  );
  assert.equal(result.summary.totalCandidates, result.candidates.length);
});

test('10000 unreachable documents stay a complete bounded scan', () => {
  const fixture = storageFixture();
  seed(fixture, 10_000);
  const result = report(fixture);
  assert.equal(result.totalDocuments, 10_000);
  assert.equal(result.scan.status, 'complete');
  assert.equal(result.scan.documentsExamined, 10_000);
  assert.equal(result.unindexed.length, 10_000);
});

test('above the scan cap core drift truncation keeps the scan honest', () => {
  const fixture = storageFixture();
  seed(fixture, 10_001);
  const result = report(fixture);
  assert.equal(result.totalDocuments, 10_001);
  assert.equal(result.scan.status, 'truncated');
  assert.equal(result.unindexed.length, 10_000);
});

test('above the hard scan cap the lifecycle scan reports truncated, never complete', () => {
  const fixture = storageFixture();
  seed(fixture, 10_001);
  const result = report(fixture);
  assert.equal(result.totalDocuments, 10_001);
  assert.equal(result.scan.status, 'truncated');
  assert.equal(result.scan.documentsExamined, 10_000);
});
