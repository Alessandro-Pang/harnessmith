import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import { sourceMaintenanceReport } from '../lib/memory/maintenance/memory-source-maintenance.js';
import { readDocumentRow } from '../lib/memory/storage/storage-rows.js';
import { withStorageTransaction } from '../lib/memory/storage/storage-transaction.js';
import { writeValidatedDocument } from '../lib/memory/storage/write-validated.js';
import { verifyDocumentSources } from '../lib/memory/verification/source-reverify.js';
import {
  readVerificationRecord,
  verificationRecordPath,
} from '../lib/memory/verification/verification-store.js';
import { type StorageFixture, storageFixture, testDocument } from './helpers/memory-storage.js';

function writeDoc(fixture: StorageFixture, overrides = {}, body?: string): string {
  const input = testDocument(fixture.namespace, overrides, body);
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db, now }) =>
    writeValidatedDocument(root, db, input, { now }),
  );
  return input.metadata.memoryId;
}

function report(fixture: StorageFixture, options: { maxTotalBytes?: number; limit?: number } = {}) {
  return withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db, scope }) =>
    sourceMaintenanceReport({
      stateRoot: fixture.runtime.stateRoot,
      root,
      db,
      namespace: scope.namespace,
      identity: {
        projectId: scope.context.projectId,
        workspaceId: scope.context.workspaceId,
      },
      projectRoot: fixture.projectRoot,
      ...options,
    }),
  );
}

function verify(fixture: StorageFixture, memoryId: string): void {
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db, scope, now }) =>
    verifyDocumentSources(
      {
        stateRoot: fixture.runtime.stateRoot,
        root,
        db,
        memoryId,
        namespace: scope.namespace,
        identity: {
          projectId: scope.context.projectId,
          workspaceId: scope.context.workspaceId,
        },
        projectRoot: fixture.projectRoot,
        record: readVerificationRecord(fixture.runtime.stateRoot, scope.namespace, memoryId),
      },
      now,
    ),
  );
}

test('maintenance reports every drift reason without mutating documents or records', () => {
  const fixture = storageFixture();
  const changedRef = join(fixture.projectRoot, 'changed.ts');
  const missingRef = join(fixture.projectRoot, 'missing.ts');
  writeFileSync(changedRef, 'v1\n');
  writeFileSync(missingRef, 'present\n');
  const changed = writeDoc(fixture, { sourceRefs: ['changed.ts'] }, '# 结论\n\nchangedmarker\n');
  const missing = writeDoc(fixture, { sourceRefs: ['missing.ts'] });
  const noAnchors = writeDoc(fixture, {
    sourceRefs: [],
    type: 'finding',
    kind: 'distilled',
  });
  const fresh = writeDoc(fixture, { sourceRefs: ['session:fresh'] });
  for (const memoryId of [changed, missing, fresh]) verify(fixture, memoryId);
  writeFileSync(changedRef, 'v2\n');
  rmSync(missingRef);

  const rowsBefore = withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ db }) =>
    [changed, missing, noAnchors, fresh].map((id) => readDocumentRow(db, id)),
  );
  const recordBefore = readFileSync(
    verificationRecordPath(fixture.runtime.stateRoot, fixture.namespace, changed),
    'utf8',
  );
  const result = report(fixture);
  assert.equal(result.mode, 'report-only');
  assert.deepEqual(result.mutation, { status: 'unchanged', reasonCode: 'report-only' });
  assert.equal(result.totalDocuments, 4);
  assert.equal(result.assessed, 4);
  assert.equal(result.truncated, false);
  const byReason = Object.fromEntries(
    result.candidates.map((item) => [item.memoryId, item.reasonCode]),
  );
  assert.equal(byReason[changed], 'source-changed');
  assert.equal(byReason[missing], 'source-missing');
  assert.equal(byReason[noAnchors], 'no-anchors');
  assert.equal(byReason[fresh], undefined);
  assert.equal(result.summary.byOutcome.inconclusive, 1);
  assert.equal(result.summary.byOutcome.proposed, 2);
  const rowsAfter = withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ db }) =>
    [changed, missing, noAnchors, fresh].map((id) => readDocumentRow(db, id)),
  );
  assert.deepEqual(rowsAfter, rowsBefore);
  assert.equal(
    readFileSync(
      verificationRecordPath(fixture.runtime.stateRoot, fixture.namespace, changed),
      'utf8',
    ),
    recordBefore,
  );
  assert.ok(existsSync(changedRef));
});

test('maintenance stays within its shared byte budget and reports truncation', () => {
  const fixture = storageFixture();
  writeFileSync(join(fixture.projectRoot, 'a.ts'), 'a'.repeat(64));
  writeFileSync(join(fixture.projectRoot, 'b.ts'), 'b'.repeat(64));
  writeDoc(fixture, { sourceRefs: ['a.ts'] });
  writeDoc(fixture, { sourceRefs: ['b.ts'] });
  const result = report(fixture, { maxTotalBytes: 64 });
  assert.equal(result.truncated, true);
  assert.equal(result.assessed, 1);
  assert.ok(result.bytesRead <= 64);
});

test('maintenance rejects invalid limits and surfaces unreadable verification records', () => {
  const fixture = storageFixture();
  const memoryId = writeDoc(fixture, { sourceRefs: ['session:s1'] });
  verify(fixture, memoryId);
  assert.throws(() => report(fixture, { limit: 0 }), /Invalid source maintenance limit/);
  assert.throws(() => report(fixture, { limit: 100_000 }), /Invalid source maintenance limit/);
  writeFileSync(
    verificationRecordPath(fixture.runtime.stateRoot, fixture.namespace, memoryId),
    '{broken',
  );
  const result = report(fixture);
  assert.equal(result.candidates[0]?.reasonCode, 'verification-record-unreadable');
  assert.equal(result.candidates[0]?.outcome, 'inconclusive');
});
