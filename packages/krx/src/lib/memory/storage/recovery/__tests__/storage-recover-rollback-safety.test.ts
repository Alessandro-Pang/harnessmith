import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import {
  type StorageFixture,
  storageFixture,
  testDocument,
} from '../../../../../__tests__/helpers/memory-storage.js';
import { renderBodyDocument } from '../../memory-digest.js';
import { StorageFailureError } from '../../storage-errors.js';
import { withStorageTransaction } from '../../storage-transaction.js';
import {
  type DocumentWriteInput,
  type FaultInjector,
  type FaultPoint,
  newOperationId,
  readStorageOperation,
  SimulatedCrashError,
  writeValidatedDocument,
} from '../../write/write-validated.js';
import { recoverStorageOperation } from '../storage-recover.js';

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

/** An update crashed in the given phase; returns the original committed bytes. */
function crashedUpdate(
  fixture: StorageFixture,
  point: FaultPoint,
): { input: DocumentWriteInput; operationId: string; oldBytes: string } {
  const input = testDocument(fixture.namespace);
  writeDoc(fixture, input);
  const oldBytes = readFileSync(bodyAbs(fixture, input), 'utf8');
  const operationId = newOperationId();
  assert.throws(
    () => writeDoc(fixture, updatedInput(input, operationId), crashAt(point)),
    SimulatedCrashError,
  );
  return { input, operationId, oldBytes };
}

test('prepared update with a manually deleted body blocks recovery and keeps the whole scene', () => {
  const fixture = storageFixture();
  const { input, operationId } = crashedUpdate(fixture, 'after-prepared');
  rmSync(bodyAbs(fixture, input));
  const staging = join(fixture.memoryRoot, 'staging', `${operationId}.md`);
  const preimage = join(fixture.memoryRoot, 'recovery', `${operationId}.preimage.md`);
  const outcome = recover(fixture, operationId);
  assert.equal(outcome.status, 'blocked');
  assert.equal(outcome.reasonCode, 'identity-drift');
  assert.equal(outcome.phase, 'prepared');
  // The pre-image is the only remaining copy of the original: never destroyed.
  assert.equal(existsSync(preimage), true);
  assert.equal(existsSync(staging), true);
  assert.equal(operationPhase(fixture, operationId), 'prepared');
});

test('body-replaced update with a manually deleted body blocks recovery and keeps the scene', () => {
  const fixture = storageFixture();
  const { input, operationId } = crashedUpdate(fixture, 'before-metadata-commit');
  assert.equal(operationPhase(fixture, operationId), 'body-replaced');
  rmSync(bodyAbs(fixture, input));
  const preimage = join(fixture.memoryRoot, 'recovery', `${operationId}.preimage.md`);
  const outcome = recover(fixture, operationId);
  assert.equal(outcome.status, 'blocked');
  assert.equal(outcome.reasonCode, 'identity-drift');
  assert.equal(outcome.phase, 'body-replaced');
  assert.equal(existsSync(preimage), true);
  assert.equal(operationPhase(fixture, operationId), 'body-replaced');
});

test('normal rollback blocks and keeps the scene when the update body is deleted mid-write', () => {
  const fixture = storageFixture();
  const input = testDocument(fixture.namespace);
  writeDoc(fixture, input);
  const operationId = newOperationId();
  const deleteBodyThenFail: FaultInjector = {
    inject(at) {
      if (at === 'before-metadata-commit') {
        rmSync(bodyAbs(fixture, input));
        throw new Error('injected failure after external body deletion');
      }
    },
  };
  assert.throws(
    () => writeDoc(fixture, updatedInput(input, operationId), deleteBodyThenFail),
    (error: unknown) => error instanceof StorageFailureError && error.code === 'recovery-required',
  );
  // Nothing may be cleaned up: the pre-image survives and the phase does not move.
  assert.equal(
    existsSync(join(fixture.memoryRoot, 'recovery', `${operationId}.preimage.md`)),
    true,
  );
  assert.equal(operationPhase(fixture, operationId), 'body-replaced');
  const outcome = recover(fixture, operationId);
  assert.equal(outcome.status, 'blocked');
  assert.equal(
    existsSync(join(fixture.memoryRoot, 'recovery', `${operationId}.preimage.md`)),
    true,
  );
});

test('create crash with an absent body stays a legitimate rollback (prepared)', () => {
  const fixture = storageFixture();
  const operationId = newOperationId();
  const input = { ...testDocument(fixture.namespace), operationId };
  assert.throws(() => writeDoc(fixture, input, crashAt('after-prepared')), SimulatedCrashError);
  assert.equal(existsSync(bodyAbs(fixture, input)), false);
  const outcome = recover(fixture, operationId);
  assert.equal(outcome.status, 'recovered');
  assert.equal(outcome.reasonCode, 'recovered-pre-image');
  assert.equal(existsSync(join(fixture.memoryRoot, 'staging', `${operationId}.md`)), false);
});

test('create crash with a manually deleted new body stays a legitimate rollback', () => {
  const fixture = storageFixture();
  const operationId = newOperationId();
  const input = { ...testDocument(fixture.namespace), operationId };
  assert.throws(() => writeDoc(fixture, input, crashAt('after-rename')), SimulatedCrashError);
  rmSync(bodyAbs(fixture, input));
  const outcome = recover(fixture, operationId);
  assert.equal(outcome.status, 'recovered');
  assert.equal(outcome.reasonCode, 'recovered-pre-image');
  assert.equal(existsSync(bodyAbs(fixture, input)), false);
});

test('prepared update whose pre-image vanished rolls back only while the body is the original', () => {
  const fixture = storageFixture();
  const { input, operationId, oldBytes } = crashedUpdate(fixture, 'after-prepared');
  rmSync(join(fixture.memoryRoot, 'recovery', `${operationId}.preimage.md`));
  const outcome = recover(fixture, operationId);
  assert.equal(outcome.status, 'recovered');
  assert.equal(outcome.reasonCode, 'recovered-pre-image');
  assert.equal(readFileSync(bodyAbs(fixture, input), 'utf8'), oldBytes);
  assert.equal(existsSync(join(fixture.memoryRoot, 'staging', `${operationId}.md`)), false);
  // The store stays writable afterwards.
  assert.equal(writeDoc(fixture, updatedInput(input, newOperationId())).status, 'committed');
});

test('body-replaced update whose pre-image vanished stays blocked with the scene intact', () => {
  const fixture = storageFixture();
  const { input, operationId } = crashedUpdate(fixture, 'before-metadata-commit');
  rmSync(join(fixture.memoryRoot, 'recovery', `${operationId}.preimage.md`));
  const newBytes = readFileSync(bodyAbs(fixture, input), 'utf8');
  const outcome = recover(fixture, operationId);
  assert.equal(outcome.status, 'blocked');
  assert.equal(operationPhase(fixture, operationId), 'body-replaced');
  assert.equal(readFileSync(bodyAbs(fixture, input), 'utf8'), newBytes);
});

test('prepared update whose pre-image vanished and body was tampered stays blocked', () => {
  const fixture = storageFixture();
  const { input, operationId } = crashedUpdate(fixture, 'after-prepared');
  rmSync(join(fixture.memoryRoot, 'recovery', `${operationId}.preimage.md`));
  writeFileSync(bodyAbs(fixture, input), 'tampered outside the operation');
  const outcome = recover(fixture, operationId);
  assert.equal(outcome.status, 'blocked');
  assert.equal(readFileSync(bodyAbs(fixture, input), 'utf8'), 'tampered outside the operation');
  assert.equal(existsSync(join(fixture.memoryRoot, 'staging', `${operationId}.md`)), true);
  assert.equal(operationPhase(fixture, operationId), 'prepared');
});

test('prepared update with both body and pre-image deleted stays blocked', () => {
  const fixture = storageFixture();
  const { input, operationId } = crashedUpdate(fixture, 'after-prepared');
  rmSync(bodyAbs(fixture, input));
  rmSync(join(fixture.memoryRoot, 'recovery', `${operationId}.preimage.md`));
  const outcome = recover(fixture, operationId);
  assert.equal(outcome.status, 'blocked');
  assert.equal(existsSync(join(fixture.memoryRoot, 'staging', `${operationId}.md`)), true);
  assert.equal(operationPhase(fixture, operationId), 'prepared');
});

test('untampered update crash still restores the exact pre-image bytes', () => {
  const fixture = storageFixture();
  const { input, operationId, oldBytes } = crashedUpdate(fixture, 'before-metadata-commit');
  const outcome = recover(fixture, operationId);
  assert.equal(outcome.status, 'recovered');
  assert.equal(outcome.reasonCode, 'recovered-pre-image');
  assert.equal(readFileSync(bodyAbs(fixture, input), 'utf8'), oldBytes);
  assert.equal(
    readFileSync(bodyAbs(fixture, input), 'utf8'),
    renderBodyDocument(input.metadata.memoryId, input.body),
  );
});
