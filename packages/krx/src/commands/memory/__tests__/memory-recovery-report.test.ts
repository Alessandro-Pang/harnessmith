import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import { capturedIo } from '../../../__tests__/helpers/harness.js';
import { storageFixture, testDocument } from '../../../__tests__/helpers/memory-storage.js';
import { sha256Text } from '../../../lib/memory/storage/canonical-json.js';
import { storageCheck } from '../../../lib/memory/storage/check/storage-check.js';
import { documentContentDigest } from '../../../lib/memory/storage/memory-digest.js';
import { withImmediateTransaction } from '../../../lib/memory/storage/storage-db.js';
import { withStorageTransaction } from '../../../lib/memory/storage/storage-transaction.js';
import {
  newOperationId,
  writeValidatedDocument,
} from '../../../lib/memory/storage/write/write-validated.js';
import { memoryMaintenance } from '../memory-maintenance.js';
import { memoryRecoverList, memoryRepairPlan } from '../memory-repair.js';
import { memoryRecover } from '../memory-storage.js';

function writeDoc(fixture: ReturnType<typeof storageFixture>, title = 'Doc') {
  const input = testDocument(fixture.namespace, { title });
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db, now }) =>
    writeValidatedDocument(root, db, input, { now }),
  );
  return input;
}

function insertOperation(
  fixture: ReturnType<typeof storageFixture>,
  phase: string,
  memoryId: string,
  bodyPath: string,
  bodyFileDigest: string,
  contentDigest = `sha256:${'00'.repeat(32)}`,
): string {
  const operationId = newOperationId();
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ db, now }) => {
    withImmediateTransaction(db, () => {
      db.prepare(
        `INSERT INTO storage_operations (
          operation_id, phase, memory_id, namespace, body_path, staging_path, preimage_path,
          preimage_existed, content_digest, body_file_digest, expected_revision, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, NULL, 0, ?, ?, NULL, ?, ?)`,
      ).run(
        operationId,
        phase,
        memoryId,
        fixture.namespace,
        bodyPath,
        `staging/${operationId}.md`,
        contentDigest,
        bodyFileDigest,
        now,
        now,
      );
    });
  });
  return operationId;
}

test('check reports an executable nextAction for recovery-required and body drift', () => {
  const fixture = storageFixture();
  const input = writeDoc(fixture);
  rmSync(join(fixture.memoryRoot, input.metadata.bodyPath));
  const missing = storageCheck(fixture.memoryRoot);
  assert.equal(missing.valid, false);
  assert.ok(missing.nextAction && /repair-plan/.test(missing.nextAction));

  const fixture2 = storageFixture();
  const input2 = writeDoc(fixture2);
  insertOperation(
    fixture2,
    'body-replaced',
    input2.metadata.memoryId,
    input2.metadata.bodyPath,
    `sha256:${'11'.repeat(32)}`,
  );
  const pending = storageCheck(fixture2.memoryRoot);
  assert.equal(pending.storageState, 'recovery-required');
  assert.ok(pending.nextAction && /recover/.test(pending.nextAction));
});

test('recover-list discovers recorded operations read-only', () => {
  const fixture = storageFixture();
  const input = writeDoc(fixture);
  const operationId = insertOperation(
    fixture,
    'body-replaced',
    input.metadata.memoryId,
    input.metadata.bodyPath,
    `sha256:${'11'.repeat(32)}`,
  );
  const io = capturedIo();
  const report = memoryRecoverList(fixture.runtime, fixture.projectRoot, io, { json: true });
  assert.ok(
    report.operations.some((op) => op.operationId === operationId && op.phase === 'body-replaced'),
  );
  assert.ok(report.pending.some((op) => op.operationId === operationId));
  // Read-only: the operation phase is unchanged.
  const still = memoryRecoverList(fixture.runtime, fixture.projectRoot, capturedIo(), {});
  assert.ok(
    still.operations.some((op) => op.operationId === operationId && op.phase === 'body-replaced'),
  );
});

test('repair-plan reports a missing body without recreating it (read-only, reversible plan)', () => {
  const fixture = storageFixture();
  const input = writeDoc(fixture);
  const bodyAbs = join(fixture.memoryRoot, input.metadata.bodyPath);
  rmSync(bodyAbs);
  const io = capturedIo();
  const plan = memoryRepairPlan(fixture.runtime, fixture.projectRoot, io, { json: true });
  assert.equal(plan.mode, 'report-only');
  assert.ok(
    plan.candidates.some(
      (c) => c.reasonCode === 'missing-body' && c.memoryId === input.metadata.memoryId,
    ),
  );
  // The missing body trigger remains; nothing was silently recreated.
  assert.equal(existsSync(bodyAbs), false);
});

test('maintain covers the missing-body repair plan', () => {
  const fixture = storageFixture();
  const input = writeDoc(fixture);
  rmSync(join(fixture.memoryRoot, input.metadata.bodyPath));
  const report = memoryMaintenance(
    fixture.runtime,
    fixture.projectRoot,
    { json: true },
    capturedIo(),
  );
  assert.ok(report.storageRepair.candidates.some((c) => c.reasonCode === 'missing-body'));
});

test('repair-plan maps pending operations without applying recovery', () => {
  const fixture = storageFixture();
  const input = writeDoc(fixture);
  const operationId = insertOperation(
    fixture,
    'body-replaced',
    input.metadata.memoryId,
    input.metadata.bodyPath,
    `sha256:${'11'.repeat(32)}`,
  );
  const plan = memoryRepairPlan(fixture.runtime, fixture.projectRoot, capturedIo(), { json: true });
  assert.ok(
    plan.candidates.some(
      (candidate) =>
        candidate.reasonCode === 'recovery-required' && candidate.operationId === operationId,
    ),
  );
  assert.ok(plan.pendingOperations.some((operation) => operation.operationId === operationId));
});

test('recover separates operationRecovered from rootValid and never fakes a missing body as recovered', () => {
  const fixture = storageFixture();
  const healthy = writeDoc(fixture, 'Healthy');
  const broken = writeDoc(fixture, 'Broken');
  // Leave a valid committed operation with a leftover staging file to clean up. The journal,
  // current body and staged bytes must all carry the identities enforced by the recovery oracle.
  const stagedContent = readFileSync(join(fixture.memoryRoot, healthy.metadata.bodyPath), 'utf8');
  const contentDigest = documentContentDigest(
    { ...healthy.metadata, revision: 1, contentDigest: '' },
    healthy.body,
  );
  const operationId = insertOperation(
    fixture,
    'committed',
    healthy.metadata.memoryId,
    healthy.metadata.bodyPath,
    sha256Text(stagedContent),
    contentDigest,
  );
  mkdirSync(join(fixture.memoryRoot, 'staging'), { recursive: true });
  writeFileSync(join(fixture.memoryRoot, `staging/${operationId}.md`), stagedContent, {
    mode: 0o600,
  });
  // A different document is missing its body: the root is NOT healthy.
  rmSync(join(fixture.memoryRoot, broken.metadata.bodyPath));

  const outcome = memoryRecover(fixture.runtime, fixture.projectRoot, operationId, capturedIo(), {
    json: true,
  });
  assert.equal(outcome.operationRecovered, true);
  assert.equal(outcome.rootValid, false);
  assert.equal(outcome.postCheck.valid, false);
});
