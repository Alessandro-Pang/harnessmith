import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, test } from 'vitest';
import { capturedIo, harnessRuntime } from '../../../__tests__/helpers/harness.js';
import { storageFixture, testDocument } from '../../../__tests__/helpers/memory-storage.js';
import { runCli } from '../../../cli.js';
import {
  appendCaptureEvents,
  newCaptureEventId,
  newCaptureRunId,
} from '../../../lib/memory/capture/capture-events.js';
import { memoryStatus } from '../../../lib/memory/capture/capture-status.js';
import { CliUsageError } from '../../../lib/memory/project/memory-scope.js';
import {
  initializeProjectStorage,
  withStorageTransaction,
} from '../../../lib/memory/storage/storage-transaction.js';
import { writeValidatedDocument } from '../../../lib/memory/storage/write/write-validated.js';
import { memoryStatusCommand } from '../memory-status.js';

test('status rejects the literal project scope as CLI_USAGE, not an empty uninitialized exit0', () => {
  const fixture = storageFixture();
  assert.throws(
    () => memoryStatus(fixture.runtime, 'project'),
    (error: unknown) => error instanceof CliUsageError && error.code === 'CLI_USAGE',
  );
  assert.throws(
    () =>
      runCli(['memory', 'status', 'project', '--json'], {
        runtime: fixture.runtime,
        io: capturedIo(),
      }),
    (error: unknown) => error instanceof CliUsageError && error.code === 'CLI_USAGE',
  );
});

test('status on an unbound project reports a real prospective root, valid:false and a nextAction', () => {
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-status-unbound-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const runtime = harnessRuntime(root);
  const project = join(root, 'checkout');
  mkdirSync(project, { recursive: true });
  const report = memoryStatus(runtime, project);
  assert.equal(report.storageState, 'uninitialized');
  assert.notEqual(report.root, '');
  assert.equal(report.valid, false);
  assert.equal(report.scope.kind, 'project');
  assert.equal(report.scope.resolution, 'unbound');
  assert.ok(report.diagnostics.some((d) => d.reasonCode === 'project-unbound' && d.nextAction));
  const commandIo = capturedIo();
  assert.equal(memoryStatusCommand(runtime, project, commandIo, { json: true }), 1);
});

test('status isolates capture counters by project scope; legacy unscoped events only count device-wide', () => {
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-status-scope-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const runtime = harnessRuntime(root, { projectMemoryStore: join(root, 'central') });
  const projA = join(root, 'a');
  const projB = join(root, 'b');
  mkdirSync(projA, { recursive: true });
  mkdirSync(projB, { recursive: true });
  const a = initializeProjectStorage(runtime, projA);
  const b = initializeProjectStorage(runtime, projB);
  const at = '2026-11-29T00:00:00.000Z';
  appendCaptureEvents(runtime.stateRoot, [
    {
      schemaVersion: 2,
      eventId: newCaptureEventId(),
      runId: newCaptureRunId(),
      at,
      outcome: 'written',
      reasonCode: 'typed-create-ready',
      projectId: a.projectId,
      namespace: 'project',
    },
    {
      schemaVersion: 2,
      eventId: newCaptureEventId(),
      runId: newCaptureRunId(),
      at,
      outcome: 'written',
      reasonCode: 'typed-create-ready',
      projectId: b.projectId,
      namespace: 'project',
    },
    // Legacy event: no projectId/namespace -> device/unscoped only.
    {
      schemaVersion: 2,
      eventId: newCaptureEventId(),
      runId: newCaptureRunId(),
      at,
      outcome: 'written',
      reasonCode: 'typed-create-ready',
    },
  ]);
  const statusA = memoryStatus(runtime, projA);
  assert.equal(statusA.candidatesWritten, 1);
  assert.equal(statusA.device.candidatesWritten, 3);
  const statusB = memoryStatus(runtime, projB);
  assert.equal(statusB.candidatesWritten, 1);
  assert.equal(statusB.device.candidatesWritten, 3);
});

test('status marks a managed store with a missing body as valid:false (managed != healthy)', () => {
  const fixture = storageFixture();
  const input = testDocument(fixture.namespace);
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db, now }) =>
    writeValidatedDocument(root, db, input, { now }),
  );
  assert.equal(memoryStatus(fixture.runtime, fixture.projectRoot).valid, true);
  rmSync(join(fixture.memoryRoot, input.metadata.bodyPath));
  const report = memoryStatus(fixture.runtime, fixture.projectRoot);
  assert.equal(report.storageState, 'managed');
  assert.equal(report.valid, false);
  assert.ok(report.diagnostics.some((d) => d.reasonCode === 'body-inconsistent'));
});

test('status shared scope resolves to the global root with a global:shared namespace filter', () => {
  const fixture = storageFixture();
  const report = memoryStatus(fixture.runtime, 'shared');
  assert.equal(report.scope.kind, 'shared');
  assert.equal(report.scope.namespace, 'global:shared');
  assert.equal(report.root, fixture.runtime.memoryHome);
});
