import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { UnsupportedSchemaError } from '@kyrbis/shared/errors/unsupported-schema';
import { test } from 'vitest';
import { readDocumentRow } from '../lib/memory/storage/storage-rows.js';
import { withStorageTransaction } from '../lib/memory/storage/storage-transaction.js';
import {
  type DocumentWriteInput,
  writeValidatedDocument,
} from '../lib/memory/storage/write-validated.js';
import {
  reanchorDocumentSources,
  verifyDocumentSources,
} from '../lib/memory/verification/source-reverify.js';
import {
  addCorroboration,
  corroborateDocumentSources,
  effectiveVerificationState,
} from '../lib/memory/verification/verification-state.js';
import {
  markVerificationUnverified,
  readVerificationRecord,
  verificationRecordPath,
  writeVerificationRecord,
} from '../lib/memory/verification/verification-store.js';
import { searchMemoryStorage } from '../lib/search/memory-search.js';
import { type StorageFixture, storageFixture, testDocument } from './helpers/memory-storage.js';

function writeDoc(
  fixture: StorageFixture,
  overrides: Partial<DocumentWriteInput['metadata']> = {},
  body?: string,
): string {
  const input = testDocument(fixture.namespace, overrides, body);
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db, now }) =>
    writeValidatedDocument(root, db, input, { now }),
  );
  return input.metadata.memoryId;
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

function sourceFile(fixture: StorageFixture, name: string, content: string): string {
  const path = join(fixture.projectRoot, name);
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, content);
  return name;
}

test('corroboration accumulates only independent sources', () => {
  const fixture = storageFixture();
  const ref = sourceFile(fixture, 'src/a.ts', 'a\n');
  const memoryId = writeDoc(fixture, { sourceRefs: [ref] });
  verify(fixture, memoryId);
  const attestation = { source: 'file:src/a.ts', session: 'ses-1' };
  assert.equal(
    corroborateDocumentSources(fixture.runtime.stateRoot, fixture.namespace, memoryId, attestation)
      .independentSources,
    1,
  );
  // Same-session retelling never adds proof count.
  assert.equal(
    corroborateDocumentSources(fixture.runtime.stateRoot, fixture.namespace, memoryId, attestation)
      .independentSources,
    1,
  );
  assert.equal(
    corroborateDocumentSources(fixture.runtime.stateRoot, fixture.namespace, memoryId, {
      source: 'file:src/b.ts',
      session: 'ses-1',
    }).independentSources,
    2,
  );
  // Another session citing the same source is still one independent source.
  assert.equal(
    corroborateDocumentSources(fixture.runtime.stateRoot, fixture.namespace, memoryId, {
      source: 'file:src/a.ts',
      session: 'ses-2',
    }).independentSources,
    2,
  );
  const record = readVerificationRecord(fixture.runtime.stateRoot, fixture.namespace, memoryId);
  assert.deepEqual(record?.corroboratedBy, ['file:src/a.ts', 'file:src/b.ts']);
  assert.ok(record);
  // The pure accumulator dedupes by source identity and rejects empty attestations.
  assert.deepEqual(
    addCorroboration(record, { source: 'file:src/a.ts', session: 'ses-3' }).corroboratedBy,
    ['file:src/a.ts', 'file:src/b.ts'],
  );
  assert.throws(
    () => addCorroboration(record, { source: ' ', session: 'ses-3' }),
    /non-empty source and session/,
  );
  assert.throws(
    () =>
      corroborateDocumentSources(
        fixture.runtime.stateRoot,
        fixture.namespace,
        writeDoc(fixture, { sourceRefs: [] }),
        { source: 'file:x', session: 'ses-1' },
      ),
    /existing verification record/,
  );
});

test('sync-facing invalidation API marks received records unverified idempotently', () => {
  const fixture = storageFixture();
  const ref = sourceFile(fixture, 'src/a.ts', 'a\n');
  const memoryId = writeDoc(fixture, { sourceRefs: [ref] });
  verify(fixture, memoryId);
  const first = markVerificationUnverified(fixture.runtime.stateRoot, fixture.namespace, [
    memoryId,
    'mem_ffffffffffffffffffffffffffffffff',
  ]);
  assert.deepEqual(first, { invalidated: 1, alreadyUnverified: 0, absent: 1 });
  const record = readVerificationRecord(fixture.runtime.stateRoot, fixture.namespace, memoryId);
  assert.equal(record?.state, 'unverified');
  assert.equal(record?.reasonCode, 'sync-applied');
  assert.equal(record?.verifiedAt, null);
  const replay = markVerificationUnverified(fixture.runtime.stateRoot, fixture.namespace, [
    memoryId,
  ]);
  assert.deepEqual(replay, { invalidated: 0, alreadyUnverified: 1, absent: 0 });
});

test('manual corrections survive search index rebuilds', () => {
  const fixture = storageFixture();
  const ref = sourceFile(fixture, 'src/a.ts', 'a\n');
  const memoryId = writeDoc(fixture, { sourceRefs: [ref] }, '# 结论\n\nrebuildmarker\n');
  verify(fixture, memoryId);
  const record = readVerificationRecord(fixture.runtime.stateRoot, fixture.namespace, memoryId);
  assert.ok(record);
  const corrected = {
    ...record,
    state: 'stale' as const,
    verifiedAt: null,
    reasonCode: 'manual-correction',
    corroboratedBy: ['file:src/a.ts'],
  };
  writeVerificationRecord(fixture.runtime.stateRoot, fixture.namespace, corrected);
  const report = searchMemoryStorage(fixture.runtime, fixture.projectRoot, 'rebuildmarker', {
    refreshIndex: true,
  });
  assert.equal(report.retrieval.usedMode, 'fulltext');
  const after = readVerificationRecord(fixture.runtime.stateRoot, fixture.namespace, memoryId);
  assert.deepEqual(after, corrected);
  // Re-anchoring preserves the manual corroboration annotation.
  const reanchored = withStorageTransaction(
    fixture.runtime,
    fixture.projectRoot,
    ({ root, db, scope, now }) =>
      reanchorDocumentSources(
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
  assert.deepEqual(reanchored.record?.corroboratedBy, ['file:src/a.ts']);
});

test('unsupported verification records fail closed without repair', () => {
  const fixture = storageFixture();
  const memoryId = writeDoc(fixture, { sourceRefs: ['session:s1'] });
  verify(fixture, memoryId);
  const path = verificationRecordPath(fixture.runtime.stateRoot, fixture.namespace, memoryId);
  const original = readFileSync(path, 'utf8');
  const drifted = { ...JSON.parse(original), schemaVersion: 99 };
  writeFileSync(path, `${JSON.stringify(drifted)}\n`);
  assert.throws(
    () => readVerificationRecord(fixture.runtime.stateRoot, fixture.namespace, memoryId),
    UnsupportedSchemaError,
  );
  const effective = withStorageTransaction(
    fixture.runtime,
    fixture.projectRoot,
    ({ db, scope }) => {
      const row = readDocumentRow(db, memoryId);
      assert.ok(row);
      return effectiveVerificationState(fixture.runtime.stateRoot, scope.namespace, row, {
        projectId: scope.context.projectId,
        workspaceId: scope.context.workspaceId,
      });
    },
  );
  assert.deepEqual(effective, {
    state: 'inconclusive',
    reasonCode: 'verification-record-unreadable',
  });
  assert.equal(readFileSync(path, 'utf8'), `${JSON.stringify(drifted)}\n`);
});
