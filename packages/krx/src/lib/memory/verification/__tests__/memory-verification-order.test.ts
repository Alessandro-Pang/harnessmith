import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import {
  type StorageFixture,
  storageFixture,
  testDocument,
} from '../../../../__tests__/helpers/memory-storage.js';
import { sha256Text } from '../../storage/canonical-json.js';
import { readStorageBody } from '../../storage/check/storage-check.js';
import { conclusionSemanticDigest, parseBodyDocument } from '../../storage/memory-digest.js';
import { metadataWithSources, readDocumentRow } from '../../storage/storage-rows.js';
import { withStorageTransaction } from '../../storage/storage-transaction.js';
import { writeValidatedDocument } from '../../storage/write/write-validated.js';
import { verifyDocumentSources } from '../source-reverify.js';
import { assessDocumentVerification, type VerificationInput } from '../source-verification.js';
import { readVerificationRecord } from '../verification-store.js';

function sourceFile(fixture: StorageFixture, name: string, content: string): string {
  const path = join(fixture.projectRoot, name);
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, content);
  return name;
}

function freshDocument(fixture: StorageFixture, refs: string[]): string {
  const input = testDocument(fixture.namespace, { sourceRefs: refs });
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db, scope, now }) => {
    writeValidatedDocument(root, db, input, { now });
    verifyDocumentSources(
      {
        stateRoot: fixture.runtime.stateRoot,
        root,
        db,
        memoryId: input.metadata.memoryId,
        namespace: scope.namespace,
        identity: {
          projectId: scope.context.projectId,
          workspaceId: scope.context.workspaceId,
        },
        projectRoot: fixture.projectRoot,
        record: null,
      },
      now,
    );
  });
  return input.metadata.memoryId;
}

function assess(
  fixture: StorageFixture,
  memoryId: string,
  overrides: Partial<VerificationInput> = {},
) {
  return withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db, scope }) =>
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
      record: readVerificationRecord(fixture.runtime.stateRoot, scope.namespace, memoryId),
      ...overrides,
    }),
  );
}

function updateDoc(
  fixture: StorageFixture,
  memoryId: string,
  changes: { body?: string; sourceRefs?: string[] },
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
        memoryId,
        updatedAt: now,
        ...(changes.sourceRefs === undefined ? {} : { sourceRefs: changes.sourceRefs }),
        semanticDigest: conclusionSemanticDigest(base.type, body.trim()),
      },
      body,
    );
    writeValidatedDocument(root, db, { ...input, expectedRevision: revision }, { now });
  });
}

test('combined workspace drift and missing source classify workspace-changed without external reads', () => {
  const fixture = storageFixture();
  const ref = sourceFile(fixture, 'src/a.ts', 'export const a = 1;\n');
  const memoryId = freshDocument(fixture, [ref]);
  rmSync(join(fixture.projectRoot, ref));
  const assessment = assess(fixture, memoryId, {
    identity: { projectId: 'prj_other', workspaceId: 'ws_other' },
  });
  assert.equal(assessment.reasonCode, 'workspace-changed');
  assert.equal(assessment.state, 'unverified');
  assert.equal(assessment.drift, true);
  assert.equal(assessment.bytesRead, 0);
  assert.deepEqual(assessment.anchors, []);
  assert.deepEqual(assessment.issues, []);
});

test('combined content drift and source drift classify content-changed without external reads', () => {
  const fixture = storageFixture();
  const ref = sourceFile(fixture, 'src/a.ts', 'export const a = 1;\n');
  const memoryId = freshDocument(fixture, [ref]);
  updateDoc(fixture, memoryId, { body: '# 结论\n\nChanged conclusion.\n' });
  writeFileSync(join(fixture.projectRoot, ref), 'export const a = 2;\n');
  const assessment = assess(fixture, memoryId);
  assert.equal(assessment.reasonCode, 'content-changed');
  assert.equal(assessment.state, 'stale');
  assert.equal(assessment.bytesRead, 0);
});

test('combined sourceRefs drift and source drift classify source-refs-changed first', () => {
  const fixture = storageFixture();
  const a = sourceFile(fixture, 'src/a.ts', 'export const a = 1;\n');
  const b = sourceFile(fixture, 'src/b.ts', 'export const b = 2;\n');
  const memoryId = freshDocument(fixture, [a]);
  updateDoc(fixture, memoryId, { sourceRefs: [b] });
  writeFileSync(join(fixture.projectRoot, a), 'export const a = 99;\n');
  const assessment = assess(fixture, memoryId);
  assert.equal(assessment.reasonCode, 'source-refs-changed');
  assert.equal(assessment.state, 'stale');
  assert.equal(assessment.bytesRead, 0);
});

test('pure external source drift still observes the source and classifies source-changed', () => {
  const fixture = storageFixture();
  const ref = sourceFile(fixture, 'src/a.ts', 'export const a = 1;\n');
  const memoryId = freshDocument(fixture, [ref]);
  writeFileSync(join(fixture.projectRoot, ref), 'export const a = 2;\n');
  const assessment = assess(fixture, memoryId);
  assert.equal(assessment.reasonCode, 'source-changed');
  assert.equal(assessment.state, 'stale');
  assert.ok(assessment.bytesRead > 0);
  assert.equal(assessment.anchors.length, 1);
  assert.equal(assessment.anchors[0]?.observedDigest, sha256Text('export const a = 2;\n'));
});

test('workspace drift alone never reads external sources', () => {
  const fixture = storageFixture();
  const ref = sourceFile(fixture, 'src/a.ts', 'export const a = 1;\n');
  const memoryId = freshDocument(fixture, [ref]);
  const assessment = assess(fixture, memoryId, {
    identity: { projectId: 'prj_other', workspaceId: 'ws_other' },
  });
  assert.equal(assessment.reasonCode, 'workspace-changed');
  assert.equal(assessment.bytesRead, 0);
});
