import assert from 'node:assert/strict';
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import { capturedIo, elementAt } from '../../../../__tests__/helpers/harness.js';
import {
  type StorageFixture,
  storageFixture,
  testDocument,
} from '../../../../__tests__/helpers/memory-storage.js';
import { runCli } from '../../../../cli.js';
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

function updatedInput(input: DocumentWriteInput, operationId: string): DocumentWriteInput {
  return {
    ...input,
    operationId,
    body: '# 结论\n\nUpdated conclusion.\n',
    metadata: { ...input.metadata, updatedAt: '2026-11-29T01:00:00.000Z' },
  };
}

function recoverCli(fixture: StorageFixture, operationId: string) {
  const io = capturedIo();
  let exit = 0;
  let thrown: unknown;
  try {
    exit = runCli(
      ['memory', 'recover', fixture.projectRoot, '--operation', operationId, '--json'],
      {
        runtime: fixture.runtime,
        io,
      },
    );
  } catch (error) {
    // The public entry converts a blocked recovery into a non-zero exit; the
    // machine-readable outcome is still logged before the error.
    thrown = error;
    exit = 1;
  }
  return { exit, thrown, outcome: JSON.parse(elementAt(io.logs, 0)) as Record<string, unknown> };
}

test('public memory recover CLI completes a staged-update crash recovery', () => {
  const fixture = storageFixture();
  const input = testDocument(fixture.namespace);
  writeDoc(fixture, input);
  const operationId = newOperationId();
  assert.throws(
    () => writeDoc(fixture, updatedInput(input, operationId), crashAt('after-staging')),
    SimulatedCrashError,
  );
  const { exit, outcome } = recoverCli(fixture, operationId);
  assert.equal(exit, 0);
  assert.equal(outcome.status, 'recovered');
  assert.equal(outcome.reasonCode, 'recovered-pre-image');
  assert.equal(outcome.phase, 'rolled-back');
  // Reads and writes stay healthy through the public surface afterwards.
  const marker = testDocument(
    fixture.namespace,
    { title: 'CLI after recover' },
    '# CLI\n\nclirecovermarker\n',
  );
  assert.equal(writeDoc(fixture, marker).status, 'committed');
  const searchIo = capturedIo();
  assert.equal(
    runCli(['memory', 'search', fixture.projectRoot, '--json', 'clirecovermarker'], {
      runtime: fixture.runtime,
      io: searchIo,
    }),
    0,
  );
  const report = JSON.parse(elementAt(searchIo.logs, 0)) as {
    matches: Array<{ memoryId: string }>;
  };
  assert.equal(report.matches.length, 1);
  assert.equal(report.matches[0]?.memoryId, marker.metadata.memoryId);
});

test('public memory recover CLI reports blocked scenes without destroying them', () => {
  const fixture = storageFixture();
  const input = testDocument(fixture.namespace);
  writeDoc(fixture, input);
  const operationId = newOperationId();
  assert.throws(
    () => writeDoc(fixture, updatedInput(input, operationId), crashAt('after-prepared')),
    SimulatedCrashError,
  );
  rmSync(join(fixture.memoryRoot, input.metadata.bodyPath));
  const { exit, thrown, outcome } = recoverCli(fixture, operationId);
  assert.equal(exit, 1);
  assert.match(String(thrown), /Memory recovery blocked: identity-drift/);
  assert.equal(outcome.status, 'blocked');
  assert.equal(outcome.reasonCode, 'identity-drift');
  assert.equal(
    existsSync(join(fixture.memoryRoot, 'recovery', `${operationId}.preimage.md`)),
    true,
  );
  const phase = withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ db }) => {
    const row = readStorageOperation(db, operationId);
    assert.ok(row);
    return row.phase;
  });
  assert.equal(phase, 'prepared');
});

test('public memory recover CLI rejects unknown operations', () => {
  const fixture = storageFixture();
  const { exit, thrown, outcome } = recoverCli(fixture, newOperationId());
  assert.equal(exit, 1);
  assert.match(String(thrown), /Memory recovery blocked: unknown-operation/);
  assert.equal(outcome.status, 'blocked');
  assert.equal(outcome.reasonCode, 'unknown-operation');
});
