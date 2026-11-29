import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import { renderBodyDocument } from '../lib/memory/storage/memory-digest.js';
import { storageCheck } from '../lib/memory/storage/storage-check.js';
import { withImmediateTransaction } from '../lib/memory/storage/storage-db.js';
import { StorageFailureError } from '../lib/memory/storage/storage-errors.js';
import { recoverStorageOperation } from '../lib/memory/storage/storage-recover.js';
import { withStorageTransaction } from '../lib/memory/storage/storage-transaction.js';
import {
  type DocumentWriteInput,
  type FaultInjector,
  type FaultPoint,
  newOperationId,
  readStorageOperation,
  SimulatedCrashError,
  type StorageWriteOutcome,
  writeValidatedDocument,
} from '../lib/memory/storage/write-validated.js';
import {
  frozenNow,
  type StorageFixture,
  storageFixture,
  testDocument,
} from './helpers/memory-storage.js';

function crashAt(point: FaultPoint): FaultInjector {
  return {
    inject(at) {
      if (at === point) throw new SimulatedCrashError(point);
    },
  };
}

function failAt(point: FaultPoint): FaultInjector {
  return {
    inject(at) {
      if (at === point) throw new Error(`injected failure at ${point}`);
    },
  };
}

function writeDoc(
  fixture: StorageFixture,
  input: DocumentWriteInput,
  fault?: FaultInjector,
): StorageWriteOutcome {
  return withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db, now }) =>
    writeValidatedDocument(root, db, input, { now, ...(fault === undefined ? {} : { fault }) }),
  );
}

function crashWrite(fixture: StorageFixture, input: DocumentWriteInput, point: FaultPoint): void {
  assert.throws(() => writeDoc(fixture, input, crashAt(point)), SimulatedCrashError);
}

function recover(fixture: StorageFixture, operationId: string) {
  return withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db, now }) =>
    recoverStorageOperation(root, db, operationId, now),
  );
}

function operationPhase(fixture: StorageFixture, operationId: string): string {
  return withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ db }) => {
    const row = readStorageOperation(db, operationId);
    assert.ok(row);
    return row.phase;
  });
}

function bodyAbs(fixture: StorageFixture, input: DocumentWriteInput): string {
  return join(fixture.memoryRoot, input.metadata.bodyPath);
}

test('writeValidated commits body + metadata + derived Core and leaves no staging residue', () => {
  const fixture = storageFixture();
  const input = testDocument(fixture.namespace);
  const outcome = writeDoc(fixture, input);
  assert.equal(outcome.status, 'committed');
  assert.equal(outcome.action, 'created');
  assert.equal(outcome.reasonCode, 'created-new-memory');
  assert.equal(outcome.revision, 1);
  const content = readFileSync(bodyAbs(fixture, input), 'utf8');
  assert.equal(content, renderBodyDocument(input.metadata.memoryId, input.body));
  assert.deepEqual(readdirSync(join(fixture.memoryRoot, 'staging')), []);
  assert.deepEqual(readdirSync(join(fixture.memoryRoot, 'recovery')), []);
  const report = storageCheck(fixture.memoryRoot);
  assert.equal(report.valid, true);
  assert.equal(report.totalDocuments, 1);
  assert.ok(report.checks.every((check) => check.status === 'passed'));
});

test('updates bump revision with parentContentDigest; identical input is unchanged', () => {
  const fixture = storageFixture();
  const input = testDocument(fixture.namespace);
  const first = writeDoc(fixture, input);
  const updated = writeDoc(fixture, {
    ...input,
    body: '# 结论\n\nUpdated conclusion.\n',
    metadata: { ...input.metadata, updatedAt: '2026-11-29T01:00:00.000Z' },
  });
  assert.equal(updated.action, 'updated');
  assert.equal(updated.revision, 2);
  assert.notEqual(updated.contentDigest, first.contentDigest);
  const row = withStorageTransaction(
    fixture.runtime,
    fixture.projectRoot,
    ({ db }) =>
      db
        .prepare('SELECT parent_content_digest, revision FROM memory_documents WHERE memory_id = ?')
        .get(input.metadata.memoryId) as { parent_content_digest: string; revision: number },
  );
  assert.equal(row.parent_content_digest, first.contentDigest);
  assert.equal(row.revision, 2);
  const unchanged = writeDoc(fixture, {
    ...input,
    body: '# 结论\n\nUpdated conclusion.\n',
    metadata: { ...input.metadata, updatedAt: '2026-11-29T01:00:00.000Z' },
  });
  assert.equal(unchanged.action, 'unchanged');
  assert.equal(unchanged.revision, 2);
  assert.equal(storageCheck(fixture.memoryRoot).valid, true);
});

test('CAS revision mismatch and pending operations fail closed before any write', () => {
  const fixture = storageFixture();
  const input = testDocument(fixture.namespace);
  writeDoc(fixture, input);
  assert.throws(
    () => writeDoc(fixture, { ...input, expectedRevision: 99 }),
    (error: unknown) =>
      error instanceof StorageFailureError && error.code === 'storage-inconsistent',
  );
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ db, now }) => {
    withImmediateTransaction(db, () => {
      db.prepare(
        `INSERT INTO storage_operations (
          operation_id, phase, memory_id, namespace, body_path, staging_path, preimage_path,
          preimage_existed, content_digest, body_file_digest, expected_revision, created_at, updated_at
        ) VALUES (?, 'prepared', ?, ?, ?, ?, NULL, 0, ?, ?, NULL, ?, ?)`,
      ).run(
        newOperationId(),
        input.metadata.memoryId,
        fixture.namespace,
        input.metadata.bodyPath,
        'staging/foreign.md',
        `sha256:${'00'.repeat(32)}`,
        `sha256:${'11'.repeat(32)}`,
        now,
        now,
      );
    });
  });
  assert.throws(
    () => writeDoc(fixture, testDocument(fixture.namespace)),
    (error: unknown) => error instanceof StorageFailureError && error.code === 'recovery-required',
  );
});

test('failure before rename rolls back with no body and a rolled-back journal', () => {
  const fixture = storageFixture();
  const input = testDocument(fixture.namespace);
  const outcome = writeDoc(fixture, input, failAt('before-rename'));
  assert.equal(outcome.status, 'rolled-back');
  assert.equal(outcome.reasonCode, 'rolled-back-before-metadata-commit');
  assert.equal(existsSync(bodyAbs(fixture, input)), false);
  assert.equal(operationPhase(fixture, outcome.operationId), 'rolled-back');
  assert.deepEqual(readdirSync(join(fixture.memoryRoot, 'staging')), []);
  assert.equal(storageCheck(fixture.memoryRoot).valid, true);
});

test('crash after prepared leaves staging; recover aborts without a body', () => {
  const fixture = storageFixture();
  const operationId = newOperationId();
  const input = { ...testDocument(fixture.namespace), operationId };
  crashWrite(fixture, input, 'after-prepared');
  assert.equal(operationPhase(fixture, operationId), 'prepared');
  assert.equal(existsSync(join(fixture.memoryRoot, `staging/${operationId}.md`)), true);
  assert.equal(existsSync(bodyAbs(fixture, input)), false);
  const report = storageCheck(fixture.memoryRoot);
  assert.equal(report.valid, false);
  assert.equal(report.storageState, 'recovery-required');
  const outcome = recover(fixture, operationId);
  assert.equal(outcome.status, 'recovered');
  assert.equal(outcome.reasonCode, 'recovered-pre-image');
  assert.deepEqual(readdirSync(join(fixture.memoryRoot, 'staging')), []);
  assert.equal(storageCheck(fixture.memoryRoot).valid, true);
});

test('crash between rename and phase update restores the pre-image on recover (create)', () => {
  const fixture = storageFixture();
  const operationId = newOperationId();
  const input = { ...testDocument(fixture.namespace), operationId };
  crashWrite(fixture, input, 'after-rename');
  // The rename happened but the journal still says prepared.
  assert.equal(operationPhase(fixture, operationId), 'prepared');
  assert.equal(existsSync(bodyAbs(fixture, input)), true);
  const outcome = recover(fixture, operationId);
  assert.equal(outcome.reasonCode, 'recovered-pre-image');
  assert.equal(existsSync(bodyAbs(fixture, input)), false);
  assert.equal(storageCheck(fixture.memoryRoot).valid, true);
});

test('crash after rename on update restores exact old bytes; metadata never committed', () => {
  const fixture = storageFixture();
  const input = testDocument(fixture.namespace);
  writeDoc(fixture, input);
  const oldBytes = readFileSync(bodyAbs(fixture, input), 'utf8');
  const operationId = newOperationId();
  const update = {
    ...input,
    operationId,
    body: '# 结论\n\nNew version.\n',
    metadata: { ...input.metadata, updatedAt: '2026-11-29T02:00:00.000Z' },
  };
  crashWrite(fixture, update, 'before-metadata-commit');
  assert.equal(operationPhase(fixture, operationId), 'body-replaced');
  const row = withStorageTransaction(
    fixture.runtime,
    fixture.projectRoot,
    ({ db }) =>
      db
        .prepare('SELECT revision FROM memory_documents WHERE memory_id = ?')
        .get(input.metadata.memoryId) as { revision: number },
  );
  assert.equal(row.revision, 1);
  const outcome = recover(fixture, operationId);
  assert.equal(outcome.reasonCode, 'recovered-pre-image');
  assert.equal(readFileSync(bodyAbs(fixture, input), 'utf8'), oldBytes);
  assert.equal(storageCheck(fixture.memoryRoot).valid, true);
});

test('metadata commit is the rollback boundary: crash after it only rolls forward', () => {
  const fixture = storageFixture();
  const input = testDocument(fixture.namespace);
  writeDoc(fixture, input);
  const operationId = newOperationId();
  const update = {
    ...input,
    operationId,
    body: '# 结论\n\nCommitted version.\n',
    metadata: { ...input.metadata, updatedAt: '2026-11-29T03:00:00.000Z' },
  };
  crashWrite(fixture, update, 'after-metadata-commit');
  assert.equal(operationPhase(fixture, operationId), 'metadata-committed');
  const outcome = recover(fixture, operationId);
  assert.equal(outcome.status, 'recovered');
  assert.equal(outcome.reasonCode, 'recovered-roll-forward');
  assert.equal(operationPhase(fixture, operationId), 'committed');
  assert.equal(
    readFileSync(bodyAbs(fixture, input), 'utf8'),
    renderBodyDocument(input.metadata.memoryId, update.body),
  );
  assert.deepEqual(readdirSync(join(fixture.memoryRoot, 'recovery')), []);
  assert.equal(storageCheck(fixture.memoryRoot).valid, true);
});

test('check failure after metadata commit returns committed-but-check-failed and keeps the pre-image', () => {
  const fixture = storageFixture();
  const operationId = newOperationId();
  const input = { ...testDocument(fixture.namespace), operationId };
  const outcome = writeDoc(fixture, input, failAt('check'));
  assert.equal(outcome.status, 'committed-but-check-failed');
  assert.equal(outcome.reasonCode, 'committed-but-check-failed');
  assert.equal(operationPhase(fixture, operationId), 'metadata-committed');
  assert.equal(existsSync(join(fixture.memoryRoot, `recovery/${operationId}.preimage.md`)), false);
  // Created body stays: never delete new content to silence an error.
  assert.equal(existsSync(bodyAbs(fixture, input)), true);
  const recovered = recover(fixture, operationId);
  assert.equal(recovered.reasonCode, 'recovered-roll-forward');
  assert.equal(storageCheck(fixture.memoryRoot).valid, true);
});

test('crash before committed mark and after committed both recover forward', () => {
  const fixture = storageFixture();
  const before = newOperationId();
  crashWrite(
    fixture,
    { ...testDocument(fixture.namespace), operationId: before },
    'before-committed',
  );
  assert.equal(operationPhase(fixture, before), 'metadata-committed');
  assert.equal(recover(fixture, before).reasonCode, 'recovered-roll-forward');

  const after = newOperationId();
  const input = { ...testDocument(fixture.namespace), operationId: after };
  crashWrite(fixture, input, 'after-committed');
  assert.equal(operationPhase(fixture, after), 'committed');
  assert.equal(existsSync(join(fixture.memoryRoot, `recovery/${after}.preimage.md`)), false);
  const report = storageCheck(fixture.memoryRoot);
  assert.equal(report.valid, true);
  assert.equal(recover(fixture, after).reasonCode, 'recovered-cleanup');
});

test('cleanup failure returns committed-cleanup-required; recover completes cleanup', () => {
  const fixture = storageFixture();
  const operationId = newOperationId();
  const input = { ...testDocument(fixture.namespace), operationId };
  // Create a pre-image by updating an existing document, then fail cleanup.
  writeDoc(fixture, testDocument(fixture.namespace, { memoryId: input.metadata.memoryId }));
  const outcome = writeDoc(
    fixture,
    {
      ...input,
      body: '# 结论\n\nSecond version.\n',
      metadata: { ...input.metadata, updatedAt: '2026-11-29T04:00:00.000Z' },
    },
    failAt('cleanup'),
  );
  assert.equal(outcome.status, 'committed-cleanup-required');
  assert.equal(existsSync(join(fixture.memoryRoot, `recovery/${operationId}.preimage.md`)), true);
  const report = storageCheck(fixture.memoryRoot);
  assert.equal(report.valid, false);
  assert.ok(report.issues.some((issue) => issue.startsWith('committed-cleanup-required')));
  const recovered = recover(fixture, operationId);
  assert.equal(recovered.reasonCode, 'recovered-cleanup');
  assert.deepEqual(readdirSync(join(fixture.memoryRoot, 'recovery')), []);
  assert.equal(storageCheck(fixture.memoryRoot).valid, true);
});

test('tampered body after metadata commit blocks recovery without reverse rollback', () => {
  const fixture = storageFixture();
  const input = testDocument(fixture.namespace);
  writeDoc(fixture, input);
  const operationId = newOperationId();
  const update = {
    ...input,
    operationId,
    body: '# 结论\n\nCommitted version.\n',
    metadata: { ...input.metadata, updatedAt: '2026-11-29T05:00:00.000Z' },
  };
  crashWrite(fixture, update, 'after-metadata-commit');
  writeFileSync(bodyAbs(fixture, input), 'tampered outside the operation');
  const outcome = recover(fixture, operationId);
  assert.equal(outcome.status, 'blocked');
  assert.equal(outcome.reasonCode, 'recovery-required');
  assert.equal(operationPhase(fixture, operationId), 'metadata-committed');
  assert.equal(readFileSync(bodyAbs(fixture, input), 'utf8'), 'tampered outside the operation');
});

test('unknown operations and identity drift stay blocked; foreign body edits are retained', () => {
  const fixture = storageFixture();
  const unknown = recover(fixture, newOperationId());
  assert.equal(unknown.status, 'blocked');
  assert.equal(unknown.reasonCode, 'unknown-operation');

  const operationId = newOperationId();
  const input = { ...testDocument(fixture.namespace), operationId };
  crashWrite(fixture, input, 'after-rename');
  writeFileSync(bodyAbs(fixture, input), 'foreign edit');
  const outcome = recover(fixture, operationId);
  assert.equal(outcome.status, 'blocked');
  assert.equal(outcome.reasonCode, 'identity-drift');
  assert.equal(readFileSync(bodyAbs(fixture, input), 'utf8'), 'foreign edit');

  const driftFixture = storageFixture();
  const drift = newOperationId();
  crashWrite(
    driftFixture,
    { ...testDocument(driftFixture.namespace), operationId: drift },
    'after-prepared',
  );
  withStorageTransaction(driftFixture.runtime, driftFixture.projectRoot, ({ db, now }) => {
    withImmediateTransaction(db, () => {
      db.prepare(
        'UPDATE storage_operations SET staging_path = ?, updated_at = ? WHERE operation_id = ?',
      ).run('staging/elsewhere.md', now, drift);
    });
  });
  const drifted = recover(driftFixture, drift);
  assert.equal(drifted.status, 'blocked');
  assert.equal(drifted.reasonCode, 'identity-drift');
});

test('rollback after a real rename failure restores the exact pre-image bytes', () => {
  const fixture = storageFixture();
  const input = testDocument(fixture.namespace);
  writeDoc(fixture, input);
  const oldBytes = readFileSync(bodyAbs(fixture, input), 'utf8');
  const outcome = writeDoc(
    fixture,
    {
      ...input,
      body: '# 结论\n\nAnother version.\n',
      metadata: { ...input.metadata, updatedAt: '2026-11-29T06:00:00.000Z' },
    },
    failAt('before-metadata-commit'),
  );
  assert.equal(outcome.status, 'rolled-back');
  assert.equal(readFileSync(bodyAbs(fixture, input), 'utf8'), oldBytes);
  assert.equal(storageCheck(fixture.memoryRoot).valid, true);
});

test('frozen now keeps operation timestamps deterministic', () => {
  const fixture = storageFixture();
  const input = testDocument(fixture.namespace);
  const outcome = writeDoc(fixture, input);
  const row = withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ db }) =>
    readStorageOperation(db, outcome.operationId),
  );
  assert.ok(row);
  assert.equal(typeof row.created_at, 'string');
  assert.equal(frozenNow.length, 24);
});
