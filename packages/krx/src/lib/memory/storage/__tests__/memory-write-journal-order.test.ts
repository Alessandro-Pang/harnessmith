import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import {
  type StorageFixture,
  storageFixture,
  testDocument,
} from '../../../../__tests__/helpers/memory-storage.js';
import { storageCheck } from '../check/storage-check.js';
import { renderBodyDocument } from '../memory-digest.js';
import { recoverStorageOperation } from '../recovery/storage-recover.js';
import { readStorageBody } from '../storage-body.js';
import { withImmediateTransaction } from '../storage-db.js';
import { StorageFailureError } from '../storage-errors.js';
import { readDocumentRow } from '../storage-rows.js';
import { withStorageTransaction } from '../storage-transaction.js';
import {
  type DocumentWriteInput,
  type FaultInjector,
  type FaultPoint,
  newOperationId,
  readStorageOperation,
  SimulatedCrashError,
  writeValidatedDocument,
} from '../write/write-validated.js';

function crashAt(point: FaultPoint): FaultInjector {
  return {
    inject(at) {
      if (at === point) throw new SimulatedCrashError(point);
    },
  };
}

function writeDoc(fixture: StorageFixture, input: DocumentWriteInput, fault?: FaultInjector) {
  return withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db, now }) =>
    writeValidatedDocument(root, db, input, { now, ...(fault === undefined ? {} : { fault }) }),
  );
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

function updatedInput(input: DocumentWriteInput, operationId: string): DocumentWriteInput {
  return {
    ...input,
    operationId,
    body: '# 结论\n\nUpdated conclusion.\n',
    metadata: { ...input.metadata, updatedAt: '2026-11-29T01:00:00.000Z' },
  };
}

function operationCount(fixture: StorageFixture): number {
  return withStorageTransaction(
    fixture.runtime,
    fixture.projectRoot,
    ({ db }) =>
      db.prepare('SELECT COUNT(*) AS total FROM storage_operations').get() as { total: number },
  ).total;
}

/** After recovery the store must accept writes and serve consistent reads. */
function assertReadWriteHealthy(fixture: StorageFixture): void {
  assert.equal(storageCheck(fixture.memoryRoot).valid, true);
  const input = testDocument(fixture.namespace);
  const outcome = writeDoc(fixture, input);
  assert.equal(outcome.status, 'committed');
  const row = withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ db }) =>
    readDocumentRow(db, input.metadata.memoryId),
  );
  assert.ok(row);
  assert.equal(row.revision, 1);
  assert.equal(
    readStorageBody(fixture.memoryRoot, input.metadata.bodyPath),
    renderBodyDocument(input.metadata.memoryId, input.body),
  );
}

test('crash before journal registration leaves no residue and keeps the store writable', () => {
  const fixture = storageFixture();
  const operationId = newOperationId();
  const input = { ...testDocument(fixture.namespace), operationId };
  assert.throws(() => writeDoc(fixture, input, crashAt('before-journal')), SimulatedCrashError);
  assert.deepEqual(readdirSync(join(fixture.memoryRoot, 'staging')), []);
  assert.deepEqual(readdirSync(join(fixture.memoryRoot, 'recovery')), []);
  assert.equal(operationCount(fixture), 0);
  assert.equal(existsSync(bodyAbs(fixture, input)), false);
  assertReadWriteHealthy(fixture);
});

test('crash after journal registration (create) recovers through the recorded operation', () => {
  const fixture = storageFixture();
  const operationId = newOperationId();
  const input = { ...testDocument(fixture.namespace), operationId };
  assert.throws(() => writeDoc(fixture, input, crashAt('after-journal')), SimulatedCrashError);
  assert.equal(operationPhase(fixture, operationId), 'prepared');
  assert.equal(existsSync(join(fixture.memoryRoot, 'staging', `${operationId}.md`)), false);
  assert.equal(existsSync(bodyAbs(fixture, input)), false);
  // The pending registered operation blocks new writes fail-closed and names itself.
  assert.throws(
    () => writeDoc(fixture, testDocument(fixture.namespace)),
    (error: unknown) =>
      error instanceof StorageFailureError &&
      error.code === 'recovery-required' &&
      error.operationId === operationId,
  );
  const outcome = recover(fixture, operationId);
  assert.equal(outcome.status, 'recovered');
  assert.equal(outcome.reasonCode, 'recovered-pre-image');
  assert.equal(operationPhase(fixture, operationId), 'rolled-back');
  assertReadWriteHealthy(fixture);
});

test('crash after journal registration (update) keeps the original body and recovers', () => {
  const fixture = storageFixture();
  const input = testDocument(fixture.namespace);
  writeDoc(fixture, input);
  const oldBytes = readFileSync(bodyAbs(fixture, input), 'utf8');
  const operationId = newOperationId();
  assert.throws(
    () => writeDoc(fixture, updatedInput(input, operationId), crashAt('after-journal')),
    SimulatedCrashError,
  );
  assert.equal(operationPhase(fixture, operationId), 'prepared');
  assert.equal(existsSync(join(fixture.memoryRoot, 'staging', `${operationId}.md`)), false);
  assert.equal(
    existsSync(join(fixture.memoryRoot, 'recovery', `${operationId}.preimage.md`)),
    false,
  );
  const outcome = recover(fixture, operationId);
  assert.equal(outcome.status, 'recovered');
  assert.equal(outcome.reasonCode, 'recovered-pre-image');
  assert.equal(readFileSync(bodyAbs(fixture, input), 'utf8'), oldBytes);
  assert.equal(storageCheck(fixture.memoryRoot).valid, true);
  assert.equal(writeDoc(fixture, updatedInput(input, newOperationId())).status, 'committed');
});

test('crash after the staging write (create) recovers through the journal', () => {
  const fixture = storageFixture();
  const operationId = newOperationId();
  const input = { ...testDocument(fixture.namespace), operationId };
  assert.throws(() => writeDoc(fixture, input, crashAt('after-staging')), SimulatedCrashError);
  assert.equal(operationPhase(fixture, operationId), 'prepared');
  assert.equal(existsSync(join(fixture.memoryRoot, 'staging', `${operationId}.md`)), true);
  assert.equal(existsSync(bodyAbs(fixture, input)), false);
  const outcome = recover(fixture, operationId);
  assert.equal(outcome.status, 'recovered');
  assert.equal(outcome.reasonCode, 'recovered-pre-image');
  assert.deepEqual(readdirSync(join(fixture.memoryRoot, 'staging')), []);
  assertReadWriteHealthy(fixture);
});

test('crash after the staging write (update) recovers without a pre-image', () => {
  const fixture = storageFixture();
  const input = testDocument(fixture.namespace);
  writeDoc(fixture, input);
  const oldBytes = readFileSync(bodyAbs(fixture, input), 'utf8');
  const operationId = newOperationId();
  assert.throws(
    () => writeDoc(fixture, updatedInput(input, operationId), crashAt('after-staging')),
    SimulatedCrashError,
  );
  assert.equal(operationPhase(fixture, operationId), 'prepared');
  assert.equal(existsSync(join(fixture.memoryRoot, 'staging', `${operationId}.md`)), true);
  assert.equal(
    existsSync(join(fixture.memoryRoot, 'recovery', `${operationId}.preimage.md`)),
    false,
  );
  assert.equal(readFileSync(bodyAbs(fixture, input), 'utf8'), oldBytes);
  const outcome = recover(fixture, operationId);
  assert.equal(outcome.status, 'recovered');
  assert.equal(outcome.reasonCode, 'recovered-pre-image');
  assert.equal(readFileSync(bodyAbs(fixture, input), 'utf8'), oldBytes);
  assert.deepEqual(readdirSync(join(fixture.memoryRoot, 'staging')), []);
  assert.equal(storageCheck(fixture.memoryRoot).valid, true);
  assert.equal(writeDoc(fixture, updatedInput(input, newOperationId())).status, 'committed');
});

test('tampered staging content fails closed during recovery and keeps the scene', () => {
  const fixture = storageFixture();
  const operationId = newOperationId();
  const input = { ...testDocument(fixture.namespace), operationId };
  assert.throws(() => writeDoc(fixture, input, crashAt('after-prepared')), SimulatedCrashError);
  const staging = join(fixture.memoryRoot, 'staging', `${operationId}.md`);
  writeFileSync(staging, 'tampered staging content');
  assert.throws(
    () => recover(fixture, operationId),
    (error: unknown) => error instanceof StorageFailureError && error.code === 'recovery-required',
  );
  assert.equal(readFileSync(staging, 'utf8'), 'tampered staging content');
  assert.equal(operationPhase(fixture, operationId), 'prepared');
});

test('tampered staging after a staged update crash fails closed without touching the body', () => {
  const fixture = storageFixture();
  const input = testDocument(fixture.namespace);
  writeDoc(fixture, input);
  const oldBytes = readFileSync(bodyAbs(fixture, input), 'utf8');
  const operationId = newOperationId();
  assert.throws(
    () => writeDoc(fixture, updatedInput(input, operationId), crashAt('after-staging')),
    SimulatedCrashError,
  );
  const staging = join(fixture.memoryRoot, 'staging', `${operationId}.md`);
  writeFileSync(staging, 'tampered staging content');
  assert.throws(
    () => recover(fixture, operationId),
    (error: unknown) => error instanceof StorageFailureError && error.code === 'recovery-required',
  );
  assert.equal(readFileSync(staging, 'utf8'), 'tampered staging content');
  assert.equal(readFileSync(bodyAbs(fixture, input), 'utf8'), oldBytes);
  assert.equal(operationPhase(fixture, operationId), 'prepared');
});

test('tampered operation path or digest stays fail-closed', () => {
  const pathFixture = storageFixture();
  const pathOperation = newOperationId();
  assert.throws(
    () =>
      writeDoc(
        pathFixture,
        { ...testDocument(pathFixture.namespace), operationId: pathOperation },
        crashAt('after-prepared'),
      ),
    SimulatedCrashError,
  );
  withStorageTransaction(pathFixture.runtime, pathFixture.projectRoot, ({ db, now }) => {
    withImmediateTransaction(db, () => {
      db.prepare(
        'UPDATE storage_operations SET staging_path = ?, updated_at = ? WHERE operation_id = ?',
      ).run('staging/elsewhere.md', now, pathOperation);
    });
  });
  const drifted = recover(pathFixture, pathOperation);
  assert.equal(drifted.status, 'blocked');
  assert.equal(drifted.reasonCode, 'identity-drift');

  const digestFixture = storageFixture();
  const digestOperation = newOperationId();
  assert.throws(
    () =>
      writeDoc(
        digestFixture,
        { ...testDocument(digestFixture.namespace), operationId: digestOperation },
        crashAt('after-prepared'),
      ),
    SimulatedCrashError,
  );
  withStorageTransaction(digestFixture.runtime, digestFixture.projectRoot, ({ db, now }) => {
    withImmediateTransaction(db, () => {
      db.prepare(
        'UPDATE storage_operations SET body_file_digest = ?, updated_at = ? WHERE operation_id = ?',
      ).run(`sha256:${'ab'.repeat(32)}`, now, digestOperation);
    });
  });
  assert.throws(
    () => recover(digestFixture, digestOperation),
    (error: unknown) => error instanceof StorageFailureError && error.code === 'recovery-required',
  );
  assert.equal(
    existsSync(join(digestFixture.memoryRoot, 'staging', `${digestOperation}.md`)),
    true,
  );
  assert.equal(operationPhase(digestFixture, digestOperation), 'prepared');
});
