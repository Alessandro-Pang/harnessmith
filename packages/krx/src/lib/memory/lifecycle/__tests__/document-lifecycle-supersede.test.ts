import assert from 'node:assert/strict';
import { test } from 'vitest';
import {
  type StorageFixture,
  storageFixture,
  testDocument,
} from '../../../../__tests__/helpers/memory-storage.js';
import { recoverStorageOperation } from '../../storage/recovery/storage-recover.js';
import {
  inboundDocumentLinks,
  readDocumentLinks,
  readDocumentRow,
} from '../../storage/storage-rows.js';
import { withStorageTransaction } from '../../storage/storage-transaction.js';
import {
  type DocumentWriteInput,
  type FaultInjector,
  SimulatedCrashError,
  writeValidatedDocument,
} from '../../storage/write/write-validated.js';
import { supersedeDocument } from '../document-lifecycle.js';

const quietIo = { log() {}, error() {} };

function twoDocuments(fixture: StorageFixture): { source: string; replacement: string } {
  const a = testDocument(fixture.namespace, { title: 'Source' });
  const b = testDocument(fixture.namespace, { title: 'Replacement' });
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db, now }) => {
    writeValidatedDocument(root, db, a, { now });
    writeValidatedDocument(root, db, b, { now });
  });
  return { source: a.metadata.memoryId, replacement: b.metadata.memoryId };
}

function supersedeInput(
  fixture: StorageFixture,
  source: string,
  replacement: string,
): DocumentWriteInput {
  return withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ db, now }) => {
    const row = readDocumentRow(db, source);
    assert.ok(row);
    return {
      metadata: {
        schemaVersion: 2,
        memoryId: source,
        type: 'finding',
        kind: 'working',
        status: 'superseded',
        title: 'Source',
        summary: 'Fixture summary',
        namespace: fixture.namespace,
        disclosure: 'project',
        relevance: { paths: [], workstreams: [], sessions: [] },
        sourceRefs: ['test:fixture'],
        createdAt: row.created_at,
        updatedAt: now,
        bodyPath: row.body_path,
        semanticDigest: row.semantic_digest,
      },
      body: '# 结论\n\nFixture conclusion.\n',
      links: [{ relation: 'superseded-by', targetMemoryId: replacement }],
      relatedLinks: [
        { memoryId: replacement, links: [{ relation: 'supersedes', targetMemoryId: source }] },
      ],
      expectedRevision: row.revision,
    };
  });
}

function reverseLinkExists(fixture: StorageFixture, source: string, replacement: string): boolean {
  return withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ db }) =>
    inboundDocumentLinks(db, source, 'supersedes').some(
      (link) => link.sourceMemoryId === replacement,
    ),
  );
}

test('crash after the source commit keeps both supersession links recoverable', () => {
  const fixture = storageFixture();
  const { source, replacement } = twoDocuments(fixture);
  const input = supersedeInput(fixture, source, replacement);
  const crashAfterCommitted: FaultInjector = {
    inject(at) {
      if (at === 'after-committed') throw new SimulatedCrashError('after-committed');
    },
  };
  assert.throws(
    () =>
      withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db, now }) =>
        writeValidatedDocument(root, db, input, { now, fault: crashAfterCommitted }),
      ),
    SimulatedCrashError,
  );
  const operationId = withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ db }) => {
    // The crash lands after the committed phase marker: the operation is
    // terminal but its cleanup residue is still recoverable.
    const row = db
      .prepare('SELECT operation_id FROM storage_operations ORDER BY created_at DESC LIMIT 1')
      .get() as { operation_id: string } | undefined;
    assert.ok(row);
    return row.operation_id;
  });
  const recovered = withStorageTransaction(
    fixture.runtime,
    fixture.projectRoot,
    ({ root, db, now }) => recoverStorageOperation(root, db, operationId, now),
  );
  assert.equal(recovered.status, 'recovered');
  // The reverse link is committed in the same transaction as the source link:
  // no crash gap may leave a one-sided supersession.
  assert.equal(reverseLinkExists(fixture, source, replacement), true);
});

test('a pre-commit failure leaves neither supersession link', () => {
  const fixture = storageFixture();
  const { source, replacement } = twoDocuments(fixture);
  const input = supersedeInput(fixture, source, replacement);
  const failBeforeCommit: FaultInjector = {
    inject(at) {
      if (at === 'before-metadata-commit') throw new Error('injected pre-commit failure');
    },
  };
  const outcome = withStorageTransaction(
    fixture.runtime,
    fixture.projectRoot,
    ({ root, db, now }) =>
      writeValidatedDocument(root, db, input, { now, fault: failBeforeCommit }),
  );
  assert.equal(outcome.status, 'rolled-back');
  assert.equal(reverseLinkExists(fixture, source, replacement), false);
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ db }) => {
    assert.deepEqual(readDocumentLinks(db, source), []);
    assert.equal(readDocumentRow(db, source)?.status, 'active');
  });
});

test('supersedeDocument writes both links and repeating it is idempotent', () => {
  const fixture = storageFixture();
  const { source, replacement } = twoDocuments(fixture);
  const first = supersedeDocument(
    fixture.runtime,
    fixture.projectRoot,
    source,
    replacement,
    quietIo,
  );
  assert.equal(first.status, 'superseded');
  assert.equal(reverseLinkExists(fixture, source, replacement), true);
  const second = supersedeDocument(
    fixture.runtime,
    fixture.projectRoot,
    source,
    replacement,
    quietIo,
  );
  assert.equal(second.action, 'unchanged');
  assert.equal(second.revision, first.revision);
  assert.equal(reverseLinkExists(fixture, source, replacement), true);
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ db }) => {
    const links = readDocumentLinks(db, source).filter((link) => link.relation === 'superseded-by');
    assert.deepEqual(links, [{ relation: 'superseded-by', targetMemoryId: replacement }]);
    const reverse = inboundDocumentLinks(db, source, 'supersedes');
    assert.deepEqual(reverse, [{ sourceMemoryId: replacement, relation: 'supersedes' }]);
  });
});
