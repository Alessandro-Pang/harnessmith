import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, test } from 'vitest';
import { capturedIo, elementAt, harnessRuntime } from '../../../__tests__/helpers/harness.js';
import {
  globalStorageFixture,
  storageFixture,
  testDocument,
} from '../../../__tests__/helpers/memory-storage.js';
import { runCli } from '../../../cli.js';
import {
  appendCaptureEvents,
  newCaptureEventId,
  newCaptureRunId,
} from '../../../lib/memory/capture/capture-events.js';
import { memoryStatus } from '../../../lib/memory/capture/capture-status.js';
import { withImmediateTransaction } from '../../../lib/memory/storage/storage-db.js';
import { withStorageTransaction } from '../../../lib/memory/storage/storage-transaction.js';
import {
  newOperationId,
  writeValidatedDocument,
} from '../../../lib/memory/storage/write/write-validated.js';
import { verifyDocumentSources } from '../../../lib/memory/verification/source-reverify.js';
import { readVerificationRecord } from '../../../lib/memory/verification/verification-store.js';
import { memoryStatusCommand } from '../memory-status.js';

test('status reports window, outcomes, reasons, kind/status, profile and Core reachability', () => {
  const fixture = storageFixture();
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db, now }) => {
    writeValidatedDocument(root, db, testDocument(fixture.namespace, { kind: 'working' }), { now });
    writeValidatedDocument(
      root,
      db,
      testDocument(fixture.namespace, { kind: 'distilled', status: 'blocked' }),
      { now },
    );
  });
  const runId = newCaptureRunId();
  appendCaptureEvents(fixture.runtime.stateRoot, [
    {
      schemaVersion: 2,
      eventId: newCaptureEventId(),
      runId,
      projectId: fixture.projectId,
      namespace: 'project',
      at: '2026-11-29T00:00:00.000Z',
      outcome: 'discovered',
      reasonCode: 'explicit-cross-task-language',
      candidateKind: 'profile',
    },
    {
      schemaVersion: 2,
      eventId: newCaptureEventId(),
      runId,
      projectId: fixture.projectId,
      namespace: 'project',
      at: '2026-11-29T00:00:01.000Z',
      outcome: 'skipped',
      reasonCode: 'one-shot',
      candidateKind: 'profile',
    },
    {
      schemaVersion: 2,
      eventId: newCaptureEventId(),
      runId,
      projectId: fixture.projectId,
      namespace: 'project',
      at: '2026-11-29T00:00:02.000Z',
      outcome: 'failed',
      reasonCode: 'secret-detected',
      candidateKind: 'input',
    },
  ]);
  const report = memoryStatus(fixture.runtime, fixture.projectRoot);
  assert.equal(report.version, 2);
  assert.equal(report.storageState, 'managed');
  assert.equal(report.discoveryRuns, 1);
  assert.equal(report.candidatesDiscovered, 1);
  assert.equal(report.candidatesSkipped, 1);
  assert.equal(report.candidatesFailed, 1);
  assert.deepEqual(report.skipReasons, { 'one-shot': 1 });
  assert.deepEqual(report.failureReasons, { 'secret-detected': 1 });
  assert.deepEqual(report.documentsByKind, { working: 1, distilled: 1 });
  assert.deepEqual(report.documentsByStatus, { active: 1, blocked: 1 });
  assert.deepEqual(report.documentsByVerification, { unverified: 2 });
  assert.equal(report.profileDimensions, 0);
  assert.deepEqual(report.profileCapacity, { used: 0, limit: 32 });
  assert.deepEqual(report.coreReachable, { reachable: 1, active: 1 });
  assert.equal(report.unindexedDocuments, 0);
  assert.equal(report.captureWindow.since, '2026-11-29T00:00:00.000Z');
  assert.equal(report.captureWindow.truncated, false);
  assert.equal(report.lastCaptureAt, '2026-11-29T00:00:02.000Z');
});

test('status documentsByVerification reflects real device-local verification records', () => {
  const fixture = storageFixture();
  let memoryId = '';
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db, now }) => {
    const input = testDocument(fixture.namespace);
    writeValidatedDocument(root, db, input, { now });
    memoryId = input.metadata.memoryId;
  });
  assert.deepEqual(memoryStatus(fixture.runtime, fixture.projectRoot).documentsByVerification, {
    unverified: 1,
  });
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db, scope, now }) => {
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
      },
      now,
    );
  });
  assert.deepEqual(memoryStatus(fixture.runtime, fixture.projectRoot).documentsByVerification, {
    fresh: 1,
  });
});

test('status distinguishes uninitialized, occupied, legacy, recovery-required and corrupt roots', () => {
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-status-states-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const runtime = harnessRuntime(root);
  const project = join(root, 'checkout');
  mkdirSync(project, { recursive: true });
  assert.equal(memoryStatus(runtime, project).storageState, 'uninitialized');

  const occupied = join(root, 'occupied');
  mkdirSync(occupied, { recursive: true });
  writeFileSync(join(occupied, 'foreign.txt'), 'x');
  // Point the runtime's global root at the occupied directory.
  const occupiedRuntime = harnessRuntime(root, { memoryHome: occupied });
  assert.equal(memoryStatus(occupiedRuntime, 'global').storageState, 'layout-occupied');

  const legacy = join(root, 'legacy');
  mkdirSync(legacy, { recursive: true });
  writeFileSync(join(legacy, 'README.md'), '# old');
  writeFileSync(join(legacy, 'core.md'), '# old');
  const legacyRuntime = harnessRuntime(root, { memoryHome: legacy });
  assert.equal(memoryStatus(legacyRuntime, 'global').storageState, 'unsupported-schema');

  const fixture = storageFixture();
  const operationId = newOperationId();
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ db, now }) => {
    withImmediateTransaction(db, () => {
      db.prepare(
        `INSERT INTO storage_operations (
          operation_id, phase, memory_id, namespace, body_path, staging_path, preimage_path,
          preimage_existed, content_digest, body_file_digest, expected_revision, created_at, updated_at
        ) VALUES (?, 'prepared', ?, ?, ?, ?, NULL, 0, ?, ?, NULL, ?, ?)`,
      ).run(
        operationId,
        'mem_0123456789abcdef0123456789abcdef',
        fixture.namespace,
        'content/x/mem_0123456789abcdef0123456789abcdef.md',
        `staging/${operationId}.md`,
        `sha256:${'00'.repeat(32)}`,
        `sha256:${'11'.repeat(32)}`,
        now,
        now,
      );
    });
  });
  assert.equal(
    memoryStatus(fixture.runtime, fixture.projectRoot).storageState,
    'recovery-required',
  );
  appendCaptureEvents(fixture.runtime.stateRoot, [
    {
      schemaVersion: 2,
      eventId: newCaptureEventId(),
      runId: newCaptureRunId(),
      projectId: fixture.projectId,
      namespace: 'project',
      at: '2026-11-29T00:00:00.000Z',
      outcome: 'failed',
      reasonCode: 'storage-inconsistent',
    },
  ]);
  const pending = memoryStatus(fixture.runtime, fixture.projectRoot);
  assert.equal(pending.candidatesFailed, 1);
  writeFileSync(join(fixture.memoryRoot, 'metadata.sqlite'), 'corrupt');
  assert.equal(memoryStatus(fixture.runtime, fixture.projectRoot).storageState, 'db-corrupt');
});

test('memory status CLI emits the bounded JSON report', () => {
  const { runtime } = globalStorageFixture();
  const io = capturedIo();
  assert.equal(runCli(['memory', 'status', 'global', '--json'], { runtime, io }), 0);
  const report = JSON.parse(elementAt(io.logs, 0));
  assert.equal(report.version, 2);
  assert.equal(report.storageState, 'managed');
  assert.deepEqual(report.profileCapacity, { used: 0, limit: 32 });
  const commandIo = capturedIo();
  const direct = memoryStatusCommand(runtime, 'global', commandIo, { json: true });
  assert.ok(typeof direct !== 'number');
  assert.equal(direct.storageState, 'managed');
});
