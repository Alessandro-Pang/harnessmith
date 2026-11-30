import assert from 'node:assert/strict';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import {
  centralProjectFixture,
  conflictingCentralProjectFixture,
} from '../../../__tests__/helpers/central-project-memory.js';
import { capturedIo } from '../../../__tests__/helpers/harness.js';
import { storageFixture } from '../../../__tests__/helpers/memory-storage.js';
import { readBootstrapMemory } from '../../../lib/bootstrap/bootstrap-memory.js';
import { freezeCheckpoint } from '../../../lib/host/host-signal-checkpoint.js';
import type { HostSignalReceipt } from '../../../lib/host/host-signal-contract.js';
import { projectMemorySnapshot } from '../../../lib/memory/project/project-memory-snapshot.js';
import { StorageFailureError } from '../../../lib/memory/storage/storage-errors.js';
import { initializeStorageRoot } from '../../../lib/memory/storage/storage-layout.js';
import { workflowRelationsForScope } from '../../../lib/workflow/workflow-relations.js';
import { projectSnapshot } from '../../../lib/workspace/project-snapshot.js';
import { validate } from '../../validate.js';
import { memoryCheck } from '../memory.js';
import { curateMemory } from '../memory-curation.js';

function receipt(taskId: string | null): HostSignalReceipt {
  return {
    schemaVersion: 1,
    signalId: `sig_${'a'.repeat(32)}`,
    event: 'PreCompact',
    receivedAt: '2026-11-29T00:00:00.000Z',
    payload: { path: '/tmp/signal.json', digest: 'sha256:0' },
    commandExact: 'krx host signal . --payload-file signal.json',
    pointers: { task: taskId === null ? null : { id: taskId }, handoff: null },
    workspace: { cwd: '/tmp/project', projectId: null, workspaceId: null },
    host: { session: null, transcriptPath: null },
  };
}

/** An unbound checkout whose `.agent-docs` is a real (occupied) directory. */
function occupiedCheckout(fixture: ReturnType<typeof storageFixture>): string {
  const project = join(fixture.root, 'unbound-checkout');
  mkdirSync(join(project, '.agent-docs', 'working', 'local-task'), { recursive: true });
  writeFileSync(join(project, '.agent-docs', 'working', 'local-task', 'task.json'), '{ invalid');
  return project;
}

/** An unbound checkout whose `.agent-docs` symlinks to a managed schema 2 root. */
function projectedCheckout(fixture: ReturnType<typeof storageFixture>): string {
  const project = join(fixture.root, 'unbound-projection');
  mkdirSync(project, { recursive: true });
  symlinkSync(fixture.memoryRoot, join(project, '.agent-docs'), 'dir');
  return project;
}

/** An unbound checkout with a real managed schema 2 directory (conflict). */
function managedCheckout(fixture: ReturnType<typeof storageFixture>): string {
  const project = join(fixture.root, 'unbound-managed');
  const root = join(project, '.agent-docs');
  mkdirSync(root, { recursive: true });
  initializeStorageRoot(root);
  return project;
}

test('validate never reads a checkout-local Task fallback for unbound or conflict projects', () => {
  const fixture = storageFixture();
  const project = occupiedCheckout(fixture);
  const io = capturedIo();
  validate(fixture.runtime, { project, json: true }, io);
  const report = JSON.parse(io.logs[0] ?? '{}') as {
    checks: Array<{ id: string; status: string }>;
  };
  // The occupied checkout ledger is never opened: no task-schema check at all.
  assert.equal(
    report.checks.some((check) => check.id === 'task-schema'),
    false,
  );
  assert.ok(report.checks.some((check) => check.id === 'task-store' && check.status === 'warning'));
});

test('host signal checkpoint degrades Task to unavailable without a bound central root', () => {
  const fixture = storageFixture();
  const project = occupiedCheckout(fixture);
  const checkpoint = freezeCheckpoint(
    fixture.runtime,
    project,
    receipt('local-task'),
    '/tmp/receipt.json',
    '2026-11-29T00:00:00.000Z',
  );
  assert.ok(checkpoint.task);
  assert.equal(checkpoint.task?.available, false);
  assert.match(checkpoint.task?.reason ?? '', /bound central project identity/);

  // Global personal scope has no Task store either.
  initializeStorageRoot(fixture.runtime.memoryHome);
  const global = freezeCheckpoint(
    fixture.runtime,
    'global',
    receipt('local-task'),
    '/tmp/receipt.json',
    '2026-11-29T00:00:00.000Z',
  );
  assert.equal(global.task?.available, false);
});

test('memory curation rejects global scope instead of reading a global Task fallback', () => {
  const fixture = storageFixture();
  initializeStorageRoot(fixture.runtime.memoryHome);
  assert.throws(
    () => curateMemory(fixture.runtime, 'global', { task: 'local-task' }, capturedIo()),
    /bound central project identity/,
  );
});

test('workflow relations expose no Tasks for global scope', () => {
  const fixture = storageFixture();
  initializeStorageRoot(fixture.runtime.memoryHome);
  const report = workflowRelationsForScope(fixture.runtime, 'global');
  assert.equal(report.summary.tasks, 0);
  assert.deepEqual(report.tasks, []);
});

test('memory check fails closed on an unbound managed projection and on a conflict central root', () => {
  const fixture = storageFixture();
  const projected = projectedCheckout(fixture);
  // The symlink target is a real managed schema 2 root, but the checkout has no
  // binding: the snapshot path alone must never authorize opening it.
  assert.throws(() => memoryCheck(fixture.runtime, projected, capturedIo()), StorageFailureError);

  const occupied = occupiedCheckout(fixture);
  assert.throws(() => memoryCheck(fixture.runtime, occupied, capturedIo()), StorageFailureError);

  const conflict = conflictingCentralProjectFixture();
  assert.throws(
    () => memoryCheck(conflict.runtime, conflict.projectRoot, capturedIo()),
    StorageFailureError,
  );
});

test('bootstrap Memory read never opens an unbound managed checkout entity', () => {
  const fixture = storageFixture();
  // A real managed schema 2 directory without a binding is a conflict: it is
  // classified fail-closed and never opened for facts.
  const managed = managedCheckout(fixture);
  const managedSnapshot = projectSnapshot(managed, {
    runtime: fixture.runtime,
    memorySnapshot: projectMemorySnapshot,
  });
  assert.equal(managedSnapshot.memory.initialized, false);
  const managedReasons: string[] = [];
  const managedRead = readBootstrapMemory(fixture.runtime, managedSnapshot, managedReasons);
  assert.equal(managedRead.state, 'invalid');
  assert.deepEqual(managedRead.metadata, []);
  assert.equal(managedRead.core, null);
  assert.ok(managedReasons.some((reason) => reason.includes('never read')));
  assert.throws(() => memoryCheck(fixture.runtime, managed, capturedIo()), StorageFailureError);

  // An unbound projection symlink exposes no initialized Memory and no facts.
  const projected = projectedCheckout(fixture);
  const snapshot = projectSnapshot(projected, {
    runtime: fixture.runtime,
    memorySnapshot: projectMemorySnapshot,
  });
  assert.equal(snapshot.memory.initialized, false);
  const directSnapshot = projectMemorySnapshot(projected);
  assert.equal(directSnapshot.initialized, false);
  assert.equal(directSnapshot.root, join(projected, '.agent-docs'));
  const reasons: string[] = [];
  const read = readBootstrapMemory(fixture.runtime, snapshot, reasons);
  assert.notEqual(read.state, 'valid');
  assert.deepEqual(read.metadata, []);
  assert.equal(read.core, null);

  const conflict = conflictingCentralProjectFixture();
  const conflictSnapshot = projectSnapshot(conflict.projectRoot, {
    runtime: conflict.runtime,
    memorySnapshot: projectMemorySnapshot,
  });
  const conflictReasons: string[] = [];
  const conflictRead = readBootstrapMemory(conflict.runtime, conflictSnapshot, conflictReasons);
  assert.equal(conflictRead.state, 'invalid');
  assert.deepEqual(conflictRead.metadata, []);
});

test('a bound central project still reads Memory and validates Task ledgers normally', () => {
  const fixture = centralProjectFixture();
  // Positive control: the binding gate must not break the legitimate path.
  const report = memoryCheck(fixture.runtime, fixture.projectRoot, capturedIo());
  assert.equal(report.valid, true);
  const snapshot = projectSnapshot(fixture.projectRoot, {
    runtime: fixture.runtime,
    memorySnapshot: projectMemorySnapshot,
  });
  assert.equal(snapshot.memory.initialized, true);
  assert.equal(readBootstrapMemory(fixture.runtime, snapshot, []).state, 'valid');
});
