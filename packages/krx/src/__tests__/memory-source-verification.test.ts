import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import { bindingPath, readProjectBinding } from '../lib/memory/project/project-registry-files.js';
import { sha256Text } from '../lib/memory/storage/canonical-json.js';
import {
  conclusionSemanticDigest,
  parseBodyDocument,
} from '../lib/memory/storage/memory-digest.js';
import { readStorageBody } from '../lib/memory/storage/storage-check.js';
import { detectStorageLayout } from '../lib/memory/storage/storage-layout.js';
import { metadataWithSources, readDocumentRow } from '../lib/memory/storage/storage-rows.js';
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
  assessDocumentVerification,
  type VerificationInput,
} from '../lib/memory/verification/source-verification.js';
import { anchorRefs } from '../lib/memory/verification/verification-record.js';
import { effectiveVerificationState } from '../lib/memory/verification/verification-state.js';
import {
  readVerificationRecord,
  verificationRecordPath,
} from '../lib/memory/verification/verification-store.js';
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

function verify(
  fixture: StorageFixture,
  memoryId: string,
  overrides: Partial<VerificationInput> = {},
) {
  return withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db, scope, now }) =>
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
        ...overrides,
      },
      now,
    ),
  );
}

function reanchor(fixture: StorageFixture, memoryId: string) {
  return withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db, scope, now }) =>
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
}

function updateDoc(
  fixture: StorageFixture,
  memoryId: string,
  changes: { body?: string; metadata?: Partial<DocumentWriteInput['metadata']> },
): void {
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db, now }) => {
    const row = readDocumentRow(db, memoryId);
    assert.ok(row);
    const {
      contentDigest: _digest,
      revision,
      parentContentDigest: _parent,
      ...base
    } = metadataWithSources(db, row);
    const body = changes.body ?? parseBodyDocument(readStorageBody(root, row.body_path)).body;
    const input = testDocument(
      fixture.namespace,
      {
        ...base,
        ...changes.metadata,
        memoryId,
        updatedAt: now,
        semanticDigest: conclusionSemanticDigest(base.type, body.trim()),
      },
      body,
    );
    writeValidatedDocument(root, db, { ...input, expectedRevision: revision }, { now });
  });
}

function sourceFile(fixture: StorageFixture, name: string, content: string): string {
  const path = join(fixture.projectRoot, name);
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, content);
  return name;
}

const nonRootTest = process.platform === 'win32' || process.getuid?.() === 0 ? test.skip : test;

test('fresh verification anchors match sourceRefs exactly with bounded observedDigest', () => {
  const fixture = storageFixture();
  const a = sourceFile(fixture, 'src/a.ts', 'export const a = 1;\n');
  const b = sourceFile(fixture, 'src/b.ts', 'export const b = 2;\n');
  const memoryId = writeDoc(fixture, { sourceRefs: [a, b, 'session:s1'] });
  const outcome = verify(fixture, memoryId);
  assert.equal(outcome.record?.state, 'fresh');
  assert.equal(outcome.candidate, null);
  const record = outcome.record;
  assert.ok(record);
  assert.deepEqual(anchorRefs(record), [a, b, 'session:s1'].sort());
  const byRef = new Map(record.anchors.map((anchor) => [anchor.ref, anchor]));
  assert.equal(byRef.get(a)?.kind, 'file');
  assert.equal(byRef.get(a)?.observedDigest, sha256Text('export const a = 1;\n'));
  assert.equal(byRef.get('session:s1')?.kind, 'reference');
  assert.equal(byRef.get('session:s1')?.observedDigest, sha256Text('session:s1'));
  const binding = readProjectBinding(fixture.runtime.stateRoot, fixture.projectRoot);
  assert.equal(record.workspaceId, binding?.workspaceId);
  assert.equal(record.projectId, fixture.projectId);
  assert.ok(record.evidenceRef.startsWith('evidence:'));
  // Device-local only: the record lives under state, never inside the managed root.
  assert.ok(
    existsSync(verificationRecordPath(fixture.runtime.stateRoot, fixture.namespace, memoryId)),
  );
  assert.equal(detectStorageLayout(fixture.memoryRoot), 'managed');
  assert.equal(existsSync(join(fixture.memoryRoot, 'verification')), false);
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
  assert.deepEqual(effective, { state: 'fresh', reasonCode: 'verified' });
});

test('documents without anchors stay unverified', () => {
  const fixture = storageFixture();
  const memoryId = writeDoc(fixture, { sourceRefs: [] });
  const outcome = verify(fixture, memoryId);
  assert.equal(outcome.record?.state, 'unverified');
  assert.equal(outcome.record?.reasonCode, 'no-anchors');
  assert.deepEqual(outcome.record?.anchors, []);
});

test('body drift invalidates fresh and produces a content-changed review candidate', () => {
  const fixture = storageFixture();
  const ref = sourceFile(fixture, 'src/a.ts', 'export const a = 1;\n');
  const memoryId = writeDoc(fixture, { sourceRefs: [ref] });
  const first = verify(fixture, memoryId);
  assert.equal(first.record?.state, 'fresh');
  updateDoc(fixture, memoryId, { body: '# 结论\n\nChanged conclusion.\n' });
  const second = verify(fixture, memoryId);
  assert.equal(second.record?.state, 'stale');
  assert.equal(second.assessment.reasonCode, 'content-changed');
  assert.equal(second.candidate?.reasonCode, 'content-changed');
  // The previously verified version is kept for audit; the document is untouched.
  assert.equal(second.record?.contentDigest, first.record?.contentDigest);
  const row = withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ db }) =>
    readDocumentRow(db, memoryId),
  );
  assert.equal(row?.status, 'active');
  assert.ok(existsSync(join(fixture.projectRoot, ref)));
});

test('shared metadata-only drift also invalidates fresh (contentDigest covers metadata)', () => {
  const fixture = storageFixture();
  const ref = sourceFile(fixture, 'src/a.ts', 'export const a = 1;\n');
  const memoryId = writeDoc(fixture, { sourceRefs: [ref] });
  verify(fixture, memoryId);
  updateDoc(fixture, memoryId, { metadata: { title: 'Renamed finding' } });
  const outcome = verify(fixture, memoryId);
  assert.equal(outcome.assessment.reasonCode, 'content-changed');
  assert.equal(outcome.record?.state, 'stale');
});

test('sourceRefs set drift is classified as source-refs-changed', () => {
  const fixture = storageFixture();
  const a = sourceFile(fixture, 'src/a.ts', 'a\n');
  const b = sourceFile(fixture, 'src/b.ts', 'b\n');
  const memoryId = writeDoc(fixture, { sourceRefs: [a] });
  verify(fixture, memoryId);
  updateDoc(fixture, memoryId, { metadata: { sourceRefs: [a, b] } });
  const outcome = verify(fixture, memoryId);
  assert.equal(outcome.assessment.reasonCode, 'source-refs-changed');
  assert.equal(outcome.record?.state, 'stale');
  assert.equal(outcome.candidate?.reasonCode, 'source-refs-changed');
});

test('external source drift produces source-changed without judging or deleting', () => {
  const fixture = storageFixture();
  const ref = sourceFile(fixture, 'src/a.ts', 'export const a = 1;\n');
  const memoryId = writeDoc(fixture, { sourceRefs: [ref] });
  verify(fixture, memoryId);
  writeFileSync(join(fixture.projectRoot, ref), 'export const a = 2;\n');
  const outcome = verify(fixture, memoryId);
  assert.equal(outcome.assessment.reasonCode, 'source-changed');
  assert.equal(outcome.record?.state, 'stale');
  assert.equal(outcome.candidate?.reasonCode, 'source-changed');
  assert.ok(existsSync(join(fixture.projectRoot, ref)));
  // Manual re-verification after review re-anchors to the current content.
  const reanchored = reanchor(fixture, memoryId);
  assert.equal(reanchored.record?.state, 'fresh');
  assert.equal(reanchored.record?.anchors[0]?.observedDigest, sha256Text('export const a = 2;\n'));
});

test('a missing source becomes stale source-missing, never an automatic deletion', () => {
  const fixture = storageFixture();
  const ref = sourceFile(fixture, 'src/a.ts', 'a\n');
  const memoryId = writeDoc(fixture, { sourceRefs: [ref] });
  verify(fixture, memoryId);
  rmSync(join(fixture.projectRoot, ref));
  const outcome = verify(fixture, memoryId);
  assert.equal(outcome.record?.state, 'stale');
  assert.equal(outcome.assessment.reasonCode, 'source-missing');
  assert.equal(outcome.candidate?.reasonCode, 'source-missing');
  const row = withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ db }) =>
    readDocumentRow(db, memoryId),
  );
  assert.equal(row?.status, 'active');
});

test('workspace rebind defaults to unverified even with identical projectId and digests', () => {
  const fixture = storageFixture();
  const ref = sourceFile(fixture, 'src/a.ts', 'stable\n');
  const memoryId = writeDoc(fixture, { sourceRefs: [ref] });
  const first = verify(fixture, memoryId);
  assert.equal(first.record?.state, 'fresh');
  const binding = readProjectBinding(fixture.runtime.stateRoot, fixture.projectRoot);
  assert.ok(binding);
  writeFileSync(
    bindingPath(fixture.runtime.stateRoot, fixture.projectRoot),
    `${JSON.stringify({ ...binding, workspaceId: `ws_${randomUUID()}` }, null, 2)}\n`,
  );
  const rebinding = readProjectBinding(fixture.runtime.stateRoot, fixture.projectRoot);
  assert.equal(rebinding?.projectId, binding.projectId);
  assert.notEqual(rebinding?.workspaceId, binding.workspaceId);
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
  assert.deepEqual(effective, { state: 'unverified', reasonCode: 'workspace-changed' });
  const outcome = verify(fixture, memoryId);
  assert.equal(outcome.record?.state, 'unverified');
  assert.equal(outcome.assessment.reasonCode, 'workspace-changed');
  assert.equal(outcome.candidate?.reasonCode, 'workspace-changed');
  // Same content, same sources, same projectId — still no inherited fresh.
  assert.equal(outcome.record?.contentDigest, first.record?.contentDigest);
  const reanchored = reanchor(fixture, memoryId);
  assert.equal(reanchored.record?.state, 'fresh');
  assert.equal(reanchored.record?.workspaceId, rebinding?.workspaceId);
});

test('out-of-bounds and non-regular sources are inconclusive, not errors', () => {
  const fixture = storageFixture();
  const memoryId = writeDoc(fixture, { sourceRefs: ['../outside.txt'] });
  const outcome = verify(fixture, memoryId);
  assert.equal(outcome.assessment.state, 'inconclusive');
  assert.equal(outcome.assessment.reasonCode, 'source-out-of-bounds');
  assert.equal(outcome.candidate?.reasonCode, 'source-out-of-bounds');
  assert.equal(outcome.record, null);

  const dirRef = 'src/dir';
  mkdirSync(join(fixture.projectRoot, dirRef), { recursive: true });
  const dirDoc = writeDoc(fixture, { sourceRefs: [dirRef] });
  assert.equal(verify(fixture, dirDoc).assessment.reasonCode, 'source-not-regular');

  // A symlink escaping the workspace is out-of-bounds even before reading.
  const outside = join(fixture.root, 'outside.txt');
  writeFileSync(outside, 'outside\n');
  symlinkSync(outside, join(fixture.projectRoot, 'escape.txt'));
  const escapeDoc = writeDoc(fixture, { sourceRefs: ['escape.txt'] });
  assert.equal(verify(fixture, escapeDoc).assessment.reasonCode, 'source-out-of-bounds');

  // An in-workspace symlink is still rejected as a non-regular source.
  writeFileSync(join(fixture.projectRoot, 'real.txt'), 'real\n');
  symlinkSync(join(fixture.projectRoot, 'real.txt'), join(fixture.projectRoot, 'link.txt'));
  const linkDoc = writeDoc(fixture, { sourceRefs: ['link.txt'] });
  assert.equal(verify(fixture, linkDoc).assessment.reasonCode, 'source-not-regular');
});

nonRootTest('an unreadable source is inconclusive and keeps the document intact', () => {
  const fixture = storageFixture();
  const ref = sourceFile(fixture, 'src/a.ts', 'a\n');
  const memoryId = writeDoc(fixture, { sourceRefs: [ref] });
  verify(fixture, memoryId);
  chmodSync(join(fixture.projectRoot, ref), 0o000);
  try {
    const outcome = verify(fixture, memoryId);
    assert.equal(outcome.record?.state, 'stale');
    assert.equal(outcome.assessment.reasonCode, 'source-unreadable');
  } finally {
    chmodSync(join(fixture.projectRoot, ref), 0o600);
  }
});

test('anchor budgets report inconclusive instead of unbounded reads', () => {
  const fixture = storageFixture();
  const a = sourceFile(fixture, 'src/a.ts', 'a\n');
  const b = sourceFile(fixture, 'src/b.ts', 'b\n');
  const memoryId = writeDoc(fixture, { sourceRefs: [a, b] });
  assert.equal(
    verify(fixture, memoryId, { budget: { maxAnchors: 1 } }).assessment.reasonCode,
    'source-budget-exhausted',
  );
  assert.equal(
    verify(fixture, memoryId, { budget: { maxFileBytes: 1 } }).assessment.reasonCode,
    'source-budget-exhausted',
  );
  assert.equal(
    verify(fixture, memoryId, { budget: { maxTotalBytes: 1 } }).assessment.reasonCode,
    'source-budget-exhausted',
  );
  // Issue-driven assessments never persist partial anchors…
  assert.equal(
    readVerificationRecord(fixture.runtime.stateRoot, fixture.namespace, memoryId),
    null,
  );
  // …so a later full verification establishes fresh without fake drift.
  assert.equal(verify(fixture, memoryId).record?.state, 'fresh');
});

test('generated-file drift only produces a review candidate', () => {
  const fixture = storageFixture();
  const ref = sourceFile(fixture, 'dist/out.js', 'console.log(1);\n');
  const memoryId = writeDoc(fixture, { sourceRefs: [ref] });
  verify(fixture, memoryId);
  // Simulate a rebuild regenerating the artifact.
  writeFileSync(join(fixture.projectRoot, ref), 'console.log(2);\n');
  const outcome = verify(fixture, memoryId);
  assert.equal(outcome.assessment.reasonCode, 'source-changed');
  assert.equal(outcome.candidate?.reasonCode, 'source-changed');
  assert.ok(existsSync(join(fixture.projectRoot, ref)));
});

test('global records verify with null binding identity and no workspace file reads', () => {
  const fixture = storageFixture();
  const memoryId = withStorageTransaction(fixture.runtime, 'global', ({ root, db, now }) => {
    const input = testDocument('global', { sourceRefs: ['session:global-1'] });
    writeValidatedDocument(root, db, input, { now });
    return input.metadata.memoryId;
  });
  const outcome = withStorageTransaction(fixture.runtime, 'global', ({ root, db, scope, now }) =>
    verifyDocumentSources(
      {
        stateRoot: fixture.runtime.stateRoot,
        root,
        db,
        memoryId,
        namespace: 'global',
        identity: { projectId: scope.context.projectId, workspaceId: scope.context.workspaceId },
        projectRoot: null,
        record: null,
      },
      now,
    ),
  );
  assert.equal(outcome.record?.state, 'fresh');
  assert.equal(outcome.record?.projectId, null);
  assert.equal(outcome.record?.workspaceId, null);
  // A file ref without a workspace cannot be observed: inconclusive, not fresh.
  const fileDoc = withStorageTransaction(fixture.runtime, 'global', ({ root, db, now }) => {
    const input = testDocument('global', { sourceRefs: ['src/a.ts'] });
    writeValidatedDocument(root, db, input, { now });
    return input.metadata.memoryId;
  });
  const fileOutcome = withStorageTransaction(fixture.runtime, 'global', ({ root, db, now }) =>
    verifyDocumentSources(
      {
        stateRoot: fixture.runtime.stateRoot,
        root,
        db,
        memoryId: fileDoc,
        namespace: 'global',
        identity: { projectId: null, workspaceId: null },
        projectRoot: null,
        record: null,
      },
      now,
    ),
  );
  assert.equal(fileOutcome.assessment.state, 'inconclusive');
  assert.equal(fileOutcome.assessment.reasonCode, 'source-no-workspace');
});

test('assessment is read-only and never persists or mutates documents', () => {
  const fixture = storageFixture();
  const ref = sourceFile(fixture, 'src/a.ts', 'a\n');
  const memoryId = writeDoc(fixture, { sourceRefs: [ref] });
  const before = withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ db }) =>
    readDocumentRow(db, memoryId),
  );
  const assessment = withStorageTransaction(
    fixture.runtime,
    fixture.projectRoot,
    ({ root, db, scope }) =>
      assessDocumentVerification({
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
        record: null,
      }),
  );
  assert.equal(assessment.state, 'unverified');
  assert.equal(assessment.reasonCode, 'no-verification-record');
  assert.equal(
    existsSync(verificationRecordPath(fixture.runtime.stateRoot, fixture.namespace, memoryId)),
    false,
  );
  const after = withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ db }) =>
    readDocumentRow(db, memoryId),
  );
  assert.deepEqual(after, before);
});
