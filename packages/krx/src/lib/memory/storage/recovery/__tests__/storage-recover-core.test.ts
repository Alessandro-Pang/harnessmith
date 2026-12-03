import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import {
  type StorageFixture,
  storageFixture,
  testDocument,
} from '../../../../../__tests__/helpers/memory-storage.js';
import { rebuildCoreProjection } from '../../core-projection.js';
import { withStorageTransaction } from '../../storage-transaction.js';
import {
  type FaultInjector,
  pendingStorageOperations,
  readStorageOperation,
  SimulatedCrashError,
  writeValidatedDocument,
} from '../../write/write-validated.js';
import { recoverStorageOperation } from '../storage-recover.js';

function crashAfterMetadataCommit(): FaultInjector {
  return {
    inject(at) {
      if (at === 'after-metadata-commit') throw new SimulatedCrashError(at);
    },
  };
}

/** An update crashed right after the metadata commit: roll-forward territory. */
function metadataCommittedUpdate(fixture: StorageFixture) {
  const input = testDocument(fixture.namespace);
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db, now }) => {
    writeValidatedDocument(root, db, input, { now });
  });
  const update = {
    ...input,
    body: '# 结论\n\nUpdated conclusion.\n',
    metadata: { ...input.metadata, updatedAt: '2026-11-29T01:00:00.000Z' },
  };
  assert.throws(
    () =>
      withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db, now }) =>
        writeValidatedDocument(root, db, update, { now, fault: crashAfterMetadataCommit() }),
      ),
    SimulatedCrashError,
  );
  const operationId = withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ db }) => {
    const operation = pendingStorageOperations(db).find(
      (candidate) => candidate.memory_id === input.metadata.memoryId,
    );
    assert.ok(operation);
    assert.equal(operation.phase, 'metadata-committed');
    return operation.operation_id;
  });
  return { input, operationId };
}

function deleteCoreEntry(fixture: StorageFixture, memoryId: string): void {
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ db }) => {
    db.prepare('DELETE FROM core_entries WHERE memory_id = ?').run(memoryId);
  });
}

test('roll-forward blocks and keeps the recovery scene when Core is unreachable', () => {
  const fixture = storageFixture();
  const { input, operationId } = metadataCommittedUpdate(fixture);
  deleteCoreEntry(fixture, input.metadata.memoryId);
  const preimage = join(fixture.memoryRoot, 'recovery', `${operationId}.preimage.md`);
  const staging = join(fixture.memoryRoot, 'staging', `${operationId}.md`);
  assert.equal(existsSync(preimage), true);
  const recovered = withStorageTransaction(
    fixture.runtime,
    fixture.projectRoot,
    ({ root, db, now }) => recoverStorageOperation(root, db, operationId, now),
  );
  assert.equal(recovered.status, 'blocked');
  assert.equal(recovered.reasonCode, 'recovery-required');
  assert.equal(recovered.phase, 'metadata-committed');
  // The scene stays intact: the pre-image survives, the committed body is
  // untouched, and the journal phase does not move. Staging was already
  // consumed by the body rename before the metadata commit.
  assert.equal(existsSync(preimage), true);
  assert.equal(existsSync(staging), false);
  assert.equal(existsSync(join(fixture.memoryRoot, input.metadata.bodyPath)), true);
  const phase = withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ db }) => {
    const operation = readStorageOperation(db, operationId);
    assert.ok(operation);
    return operation.phase;
  });
  assert.equal(phase, 'metadata-committed');
});

test('roll-forward succeeds once Core reachability is restored', () => {
  const fixture = storageFixture();
  const { input, operationId } = metadataCommittedUpdate(fixture);
  deleteCoreEntry(fixture, input.metadata.memoryId);
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ db, now }) => {
    rebuildCoreProjection(db, now);
  });
  const recovered = withStorageTransaction(
    fixture.runtime,
    fixture.projectRoot,
    ({ root, db, now }) => recoverStorageOperation(root, db, operationId, now),
  );
  assert.equal(recovered.status, 'recovered');
  assert.equal(recovered.reasonCode, 'recovered-roll-forward');
  assert.equal(
    existsSync(join(fixture.memoryRoot, 'recovery', `${operationId}.preimage.md`)),
    false,
  );
  assert.equal(existsSync(join(fixture.memoryRoot, 'staging', `${operationId}.md`)), false);
});

test('committed cleanup also blocks when Core reachability is lost', () => {
  const fixture = storageFixture();
  const input = testDocument(fixture.namespace);
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db, now }) => {
    writeValidatedDocument(root, db, input, { now });
  });
  const update = {
    ...input,
    body: '# 结论\n\nUpdated conclusion.\n',
    metadata: { ...input.metadata, updatedAt: '2026-11-29T01:00:00.000Z' },
  };
  const failAtCleanup: FaultInjector = {
    inject(at) {
      if (at === 'cleanup') throw new Error('injected cleanup failure');
    },
  };
  const outcome = withStorageTransaction(
    fixture.runtime,
    fixture.projectRoot,
    ({ root, db, now }) => writeValidatedDocument(root, db, update, { now, fault: failAtCleanup }),
  );
  assert.equal(outcome.status, 'committed-cleanup-required');
  deleteCoreEntry(fixture, input.metadata.memoryId);
  const recovered = withStorageTransaction(
    fixture.runtime,
    fixture.projectRoot,
    ({ root, db, now }) => recoverStorageOperation(root, db, outcome.operationId, now),
  );
  assert.equal(recovered.status, 'blocked');
  assert.equal(recovered.reasonCode, 'recovery-required');
  assert.equal(
    existsSync(join(fixture.memoryRoot, 'recovery', `${outcome.operationId}.preimage.md`)),
    true,
  );
});
