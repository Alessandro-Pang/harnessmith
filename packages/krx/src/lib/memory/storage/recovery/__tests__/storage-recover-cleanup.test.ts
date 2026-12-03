import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import {
  type StorageFixture,
  storageFixture,
  testDocument,
} from '../../../../../__tests__/helpers/memory-storage.js';
import { renderBodyDocument } from '../../memory-digest.js';
import { withStorageTransaction } from '../../storage-transaction.js';
import { type FaultInjector, writeValidatedDocument } from '../../write/write-validated.js';
import { recoverStorageOperation } from '../storage-recover.js';

function failAtCleanup(): FaultInjector {
  return {
    inject(at) {
      if (at === 'cleanup') throw new Error('injected cleanup failure');
    },
  };
}

function committedUpdateWithResidue(fixture: StorageFixture) {
  const input = testDocument(fixture.namespace);
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db, now }) => {
    writeValidatedDocument(root, db, input, { now });
  });
  const update = {
    ...input,
    body: '# 结论\n\nUpdated conclusion.\n',
    metadata: { ...input.metadata, updatedAt: '2026-11-29T01:00:00.000Z' },
  };
  const outcome = withStorageTransaction(
    fixture.runtime,
    fixture.projectRoot,
    ({ root, db, now }) =>
      writeValidatedDocument(root, db, update, { now, fault: failAtCleanup() }),
  );
  assert.equal(outcome.status, 'committed-cleanup-required');
  return { input, update, operationId: outcome.operationId };
}

test('committed cleanup verifies row/body consistency before removing the pre-image', () => {
  const fixture = storageFixture();
  const { input, operationId } = committedUpdateWithResidue(fixture);
  const preimage = join(fixture.memoryRoot, 'recovery', `${operationId}.preimage.md`);
  assert.equal(existsSync(preimage), true);
  // Manual edit after commit: the body no longer matches the committed row.
  writeFileSync(
    join(fixture.memoryRoot, input.metadata.bodyPath),
    renderBodyDocument(input.metadata.memoryId, '# 结论\n\nManually tampered.\n'),
  );
  const recovered = withStorageTransaction(
    fixture.runtime,
    fixture.projectRoot,
    ({ root, db, now }) => recoverStorageOperation(root, db, operationId, now),
  );
  assert.equal(recovered.status, 'blocked');
  assert.equal(recovered.reasonCode, 'recovery-required');
  // The pre-image is the only remaining copy of the prior content: retained.
  assert.equal(existsSync(preimage), true);
});

test('committed cleanup also blocks when the row digest drifted from the operation', () => {
  const fixture = storageFixture();
  const { operationId } = committedUpdateWithResidue(fixture);
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ db }) => {
    db.prepare('UPDATE memory_documents SET content_digest = ?').run(`sha256:${'ab'.repeat(32)}`);
  });
  const recovered = withStorageTransaction(
    fixture.runtime,
    fixture.projectRoot,
    ({ root, db, now }) => recoverStorageOperation(root, db, operationId, now),
  );
  assert.equal(recovered.status, 'blocked');
  assert.equal(recovered.reasonCode, 'recovery-required');
  assert.equal(
    existsSync(join(fixture.memoryRoot, 'recovery', `${operationId}.preimage.md`)),
    true,
  );
});

test('untampered committed residue still cleans up successfully', () => {
  const fixture = storageFixture();
  const { operationId } = committedUpdateWithResidue(fixture);
  const recovered = withStorageTransaction(
    fixture.runtime,
    fixture.projectRoot,
    ({ root, db, now }) => recoverStorageOperation(root, db, operationId, now),
  );
  assert.equal(recovered.status, 'recovered');
  assert.equal(recovered.reasonCode, 'recovered-cleanup');
  assert.equal(
    existsSync(join(fixture.memoryRoot, 'recovery', `${operationId}.preimage.md`)),
    false,
  );
  assert.equal(existsSync(join(fixture.memoryRoot, 'staging', `${operationId}.md`)), false);
});
