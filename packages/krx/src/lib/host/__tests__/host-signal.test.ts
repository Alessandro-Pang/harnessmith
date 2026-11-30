import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { digestPath } from '@kyrbis/shared/filesystem/digest';
import { test } from 'vitest';
import { capturedIo } from '../../../__tests__/helpers/harness.js';
import { type StorageFixture, storageFixture } from '../../../__tests__/helpers/memory-storage.js';
import { hostSignalCommand } from '../../../commands/replay/host-signal.js';
import { acceptHandoff } from '../../memory/handoff/handoff-claims.js';
import { captureHandoffStorage } from '../../memory/handoff/handoff-store.js';
import { withStorageTransaction } from '../../memory/storage/storage-transaction.js';
import { processHostSignal } from '../host-signal.js';
import {
  codexHookSignalInput,
  type HostSignalInput,
  validateHostSignalReceipt,
} from '../host-signal-contract.js';
import { hostSignalPaths, readHostSignalCursor } from '../host-signal-store.js';

const signalA = `sig_${'a'.repeat(32)}`;
const commandLine = 'krx host signal . --payload-file signal.json --json';

function signalInput(overrides: Partial<HostSignalInput> = {}): HostSignalInput {
  return {
    signalId: signalA,
    event: 'PreCompact',
    payloadText: '{"trigger":"auto","turn_id":"turn-1"}',
    payloadPath: '/tmp/signal-envelope.json',
    commandExact: commandLine,
    ...overrides,
  };
}

function stateDigest(fixture: StorageFixture): string | null {
  return digestPath(join(fixture.runtime.stateRoot, 'host-signals'));
}

test('a new signal persists receipt, frozen checkpoint and cursor last', () => {
  const fixture = storageFixture();
  const io = capturedIo();
  const result = processHostSignal(fixture.runtime, fixture.projectRoot, signalInput(), io, {
    json: true,
  });
  assert.equal(result.status, 'persisted');
  assert.equal(result.action, 'created');
  assert.deepEqual(result.persisted, { receipt: true, checkpoint: true, cursor: true });
  assert.equal(result.supplement.state, 'skipped');
  assert.ok(result.receiptPath && existsSync(result.receiptPath));
  assert.ok(result.checkpointPath && existsSync(result.checkpointPath));

  const receipt = validateHostSignalReceipt(JSON.parse(readFileSync(result.receiptPath, 'utf8')));
  assert.equal(receipt.signalId, signalA);
  assert.equal(receipt.event, 'PreCompact');
  assert.equal(receipt.commandExact, commandLine);
  assert.equal(receipt.workspace.projectId, fixture.projectId);
  assert.ok(receipt.workspace.workspaceId);
  assert.equal(receipt.payload.path, '/tmp/signal-envelope.json');

  const checkpoint = JSON.parse(readFileSync(result.checkpointPath, 'utf8'));
  assert.equal(checkpoint.signalId, signalA);
  assert.equal(checkpoint.receiptPath, result.receiptPath);
  assert.deepEqual(checkpoint.activeHandoffs, []);

  const paths = hostSignalPaths(fixture.runtime, fixture.projectId);
  const cursor = readHostSignalCursor(fixture.runtime, fixture.projectId);
  assert.equal(cursor?.lastSignalId, signalA);
  assert.equal(cursor?.receiptPath, result.receiptPath);
  assert.equal(cursor?.checkpointPath, result.checkpointPath);
  assert.ok(existsSync(paths.cursor));
  // The JSON result is the machine-readable contract.
  assert.equal(JSON.parse(io.logs[0] ?? '').status, 'persisted');
});

test('an identical replay is unchanged with zero mutation', () => {
  const fixture = storageFixture();
  const input = signalInput();
  processHostSignal(fixture.runtime, fixture.projectRoot, input, capturedIo());
  const before = stateDigest(fixture);
  const replay = processHostSignal(fixture.runtime, fixture.projectRoot, input, capturedIo());
  assert.equal(replay.status, 'unchanged');
  assert.equal(replay.reasonCode, 'duplicate-signal-state-proven');
  assert.equal(replay.action, 'unchanged');
  assert.equal(stateDigest(fixture), before);
});

test('payload, command or path drift gets new-payload-required and zero mutation', () => {
  const fixture = storageFixture();
  processHostSignal(fixture.runtime, fixture.projectRoot, signalInput(), capturedIo());
  const before = stateDigest(fixture);
  const drifts: Array<[string, Partial<HostSignalInput>]> = [
    ['signal-payload-drift', { payloadText: '{"trigger":"manual","turn_id":"turn-1"}' }],
    ['signal-command-drift', { commandExact: 'krx host signal . --different' }],
    ['signal-path-drift', { payloadPath: '/tmp/moved-envelope.json' }],
  ];
  for (const [reasonCode, override] of drifts) {
    const result = processHostSignal(
      fixture.runtime,
      fixture.projectRoot,
      signalInput(override),
      capturedIo(),
    );
    assert.equal(result.status, 'new-payload-required');
    assert.equal(result.reasonCode, reasonCode);
    assert.equal(result.action, 'none');
    assert.deepEqual(result.persisted, { receipt: false, checkpoint: false, cursor: false });
    assert.equal(stateDigest(fixture), before);
  }
});

test('unwritable signal storage reports checkpoint-not-persisted/guided, never success', () => {
  const fixture = storageFixture();
  mkdirSync(fixture.runtime.stateRoot, { recursive: true });
  // Occupy the host-signals root with a regular file: nothing can be persisted.
  writeFileSync(join(fixture.runtime.stateRoot, 'host-signals'), 'occupied');
  const result = processHostSignal(
    fixture.runtime,
    fixture.projectRoot,
    signalInput(),
    capturedIo(),
  );
  assert.equal(result.status, 'checkpoint-not-persisted');
  assert.equal(result.reasonCode, 'checkpoint-not-persisted');
  assert.deepEqual(result.persisted, { receipt: false, checkpoint: false, cursor: false });
  assert.ok(result.guidance?.includes('guided'));
  assert.equal(result.cursor, undefined);
});

test('a failed cursor advance keeps receipt/checkpoint but does not claim consumption', () => {
  const fixture = storageFixture();
  const paths = hostSignalPaths(fixture.runtime, fixture.projectId);
  mkdirSync(paths.cursor, { recursive: true }); // cursor.json occupied by a directory
  const result = processHostSignal(
    fixture.runtime,
    fixture.projectRoot,
    signalInput(),
    capturedIo(),
  );
  assert.equal(result.status, 'checkpoint-not-persisted');
  assert.deepEqual(result.persisted, { receipt: true, checkpoint: true, cursor: false });
  assert.ok(result.receiptPath && existsSync(result.receiptPath));
  assert.ok(result.checkpointPath && existsSync(result.checkpointPath));
  assert.ok(result.guidance?.includes('not proven consumed'));
});

test('an unreadable Task pointer degrades the checkpoint honestly', () => {
  const fixture = storageFixture();
  const result = processHostSignal(
    fixture.runtime,
    fixture.projectRoot,
    signalInput({ pointers: { task: { id: 'missing-task' } } }),
    capturedIo(),
  );
  assert.equal(result.status, 'persisted');
  const checkpoint = JSON.parse(readFileSync(result.checkpointPath ?? '', 'utf8'));
  assert.equal(checkpoint.task.id, 'missing-task');
  assert.equal(checkpoint.task.available, false);
  assert.ok(checkpoint.task.reason);
});

test('the frozen checkpoint carries the handoff claim state and identity-only offers', () => {
  const fixture = storageFixture();
  const captured = captureHandoffStorage(fixture.runtime, fixture.projectRoot, {
    session: 'host-thread-42',
    title: 'Signal checkpoint handoff',
    objective: 'Freeze the recovery point.',
    completed: 'Storage verified.',
    next: 'Resume from the frozen checkpoint.',
    reason: 'compaction',
  });
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db, scope, now }) => {
    acceptHandoff(
      root,
      db,
      scope.namespace,
      { session: 'host-thread-42', generation: 1, owner: 'owner-a' },
      now,
    );
  });
  const result = processHostSignal(
    fixture.runtime,
    fixture.projectRoot,
    signalInput({
      pointers: { handoff: { sessionBase: 'host-thread-42', handoffGeneration: 1 } },
    }),
    capturedIo(),
  );
  assert.equal(result.status, 'persisted');
  const checkpoint = JSON.parse(readFileSync(result.checkpointPath ?? '', 'utf8'));
  assert.equal(checkpoint.handoff.claimState, 'accepted');
  assert.equal(checkpoint.handoff.memoryId, captured.memoryId);
  assert.deepEqual(checkpoint.activeHandoffs, [
    { memoryId: captured.memoryId, sessionBase: 'host-thread-42', handoffGeneration: 1 },
  ]);
  assert.ok(!JSON.stringify(checkpoint).includes('Resume from the frozen checkpoint.'));
});

test('the optional supplement commits through the typed writer after the deterministic records', () => {
  const fixture = storageFixture();
  const envelope = join(fixture.root, 'signal-envelope.json');
  writeFileSync(
    envelope,
    JSON.stringify({
      signalId: signalA,
      event: 'PreCompact',
      payload: { trigger: 'auto' },
      commandExact: commandLine,
    }),
  );
  const supplement = join(fixture.root, 'supplement.json');
  writeFileSync(
    supplement,
    JSON.stringify({
      session: 'host-thread-42',
      title: 'Supplement handoff',
      objective: 'Carry the model supplement.',
      completed: 'Deterministic receipt persisted.',
      next: 'Continue from the supplement.',
      reason: 'compaction',
    }),
  );
  const result = hostSignalCommand(
    fixture.runtime,
    fixture.projectRoot,
    { payloadFile: envelope, supplementFile: supplement, json: true },
    capturedIo(),
  );
  assert.equal(result.status, 'persisted');
  assert.equal(result.supplement.state, 'committed');
  assert.ok(result.supplement.path && existsSync(result.supplement.path));
  assert.deepEqual(result.persisted, { receipt: true, checkpoint: true, cursor: true });
});

test('a failed supplement never revokes the saved deterministic records', () => {
  const fixture = storageFixture();
  const envelope = join(fixture.root, 'signal-envelope.json');
  writeFileSync(
    envelope,
    JSON.stringify({
      signalId: signalA,
      event: 'PreCompact',
      payload: { trigger: 'auto' },
      commandExact: commandLine,
    }),
  );
  const supplement = join(fixture.root, 'bad-supplement.json');
  // Missing required handoff fields: the typed writer must reject it.
  writeFileSync(supplement, JSON.stringify({ session: 'host-thread-42', title: 'Incomplete' }));
  const io = capturedIo();
  const result = hostSignalCommand(
    fixture.runtime,
    fixture.projectRoot,
    { payloadFile: envelope, supplementFile: supplement, json: true },
    io,
  );
  assert.equal(result.status, 'persisted');
  assert.equal(result.supplement.state, 'failed');
  assert.deepEqual(result.persisted, { receipt: true, checkpoint: true, cursor: true });
  assert.ok(result.receiptPath && existsSync(result.receiptPath));
  assert.ok(result.checkpointPath && existsSync(result.checkpointPath));
  assert.equal(readHostSignalCursor(fixture.runtime, fixture.projectId)?.lastSignalId, signalA);
});

test('managed Codex PreCompact/SessionEnd payloads map to deterministic receipts', () => {
  const fixture = storageFixture();
  const preCompactText = JSON.stringify({
    session_id: 'thr_123',
    transcript_path: null,
    cwd: fixture.projectRoot,
    hook_event_name: 'PreCompact',
    turn_id: 'turn-9',
    trigger: 'auto',
  });
  const preCompact = codexHookSignalInput(JSON.parse(preCompactText), preCompactText, commandLine);
  assert.equal(preCompact.event, 'PreCompact');
  assert.equal(preCompact.host?.session, 'thr_123');
  const first = processHostSignal(fixture.runtime, fixture.projectRoot, preCompact, capturedIo());
  assert.equal(first.status, 'persisted');
  const replay = processHostSignal(fixture.runtime, fixture.projectRoot, preCompact, capturedIo());
  assert.equal(replay.status, 'unchanged');
  assert.equal(replay.signalId, first.signalId);

  const sessionEndText = JSON.stringify({
    session_id: 'thr_123',
    transcript_path: null,
    cwd: fixture.projectRoot,
    hook_event_name: 'SessionEnd',
    reason: 'other',
  });
  const sessionEnd = codexHookSignalInput(JSON.parse(sessionEndText), sessionEndText, commandLine);
  const ended = processHostSignal(fixture.runtime, fixture.projectRoot, sessionEnd, capturedIo());
  assert.equal(ended.status, 'persisted');
  assert.notEqual(ended.signalId, first.signalId);
  const receipt = validateHostSignalReceipt(
    JSON.parse(readFileSync(ended.receiptPath ?? '', 'utf8')),
  );
  assert.equal(receipt.event, 'SessionEnd');
  assert.equal(receipt.host.session, 'thr_123');

  // Only the two verified managed events are accepted; no second transport.
  const stopText = JSON.stringify({
    session_id: 'thr_123',
    transcript_path: null,
    cwd: fixture.projectRoot,
    hook_event_name: 'Stop',
  });
  assert.throws(
    () => codexHookSignalInput(JSON.parse(stopText), stopText, commandLine),
    /Unsupported managed Codex hook event/,
  );
});
