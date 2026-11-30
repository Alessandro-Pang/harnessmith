import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import { capturedIo } from '../../../__tests__/helpers/harness.js';
import { storageFixture } from '../../../__tests__/helpers/memory-storage.js';
import { processHostSignal } from '../host-signal.js';
import type { HostSignalInput } from '../host-signal-contract.js';
import { hostSignalPaths, readHostSignalCursor, signalPayloadPath } from '../host-signal-store.js';

/**
 * A duplicate replay may only claim `unchanged` after every persisted artifact
 * (payload, checkpoint, cursor) is verified under the store lock. Missing
 * stages are recovered; drifted artifacts are never overwritten or claimed.
 */

const signalA = `sig_${'a'.repeat(32)}`;
const signalB = `sig_${'b'.repeat(32)}`;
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

function checkpointFile(fixture: ReturnType<typeof storageFixture>, id = signalA): string {
  return join(hostSignalPaths(fixture.runtime, fixture.projectId).checkpoints, `${id}.json`);
}

test('after a failed cursor advance the same replay never claims consumption', () => {
  const fixture = storageFixture();
  const paths = hostSignalPaths(fixture.runtime, fixture.projectId);
  mkdirSync(paths.cursor, { recursive: true }); // cursor.json occupied by a directory
  const first = processHostSignal(
    fixture.runtime,
    fixture.projectRoot,
    signalInput(),
    capturedIo(),
  );
  assert.equal(first.status, 'checkpoint-not-persisted');
  assert.deepEqual(first.persisted, { receipt: true, checkpoint: true, cursor: false });

  const replay = processHostSignal(
    fixture.runtime,
    fixture.projectRoot,
    signalInput(),
    capturedIo(),
  );
  assert.notEqual(replay.status, 'unchanged');
  assert.equal(replay.status, 'checkpoint-not-persisted');
  assert.equal(replay.persisted.cursor, false);
  assert.equal(replay.persisted.receipt, true);
  assert.equal(replay.persisted.checkpoint, true);
});

test('a missing checkpoint stage is recovered by the replay, not claimed unchanged', () => {
  const fixture = storageFixture();
  const first = processHostSignal(
    fixture.runtime,
    fixture.projectRoot,
    signalInput(),
    capturedIo(),
  );
  assert.equal(first.status, 'persisted');
  const receiptBytes = readFileSync(first.receiptPath ?? '', 'utf8');
  rmSync(checkpointFile(fixture));

  const replay = processHostSignal(
    fixture.runtime,
    fixture.projectRoot,
    signalInput(),
    capturedIo(),
  );
  assert.equal(replay.persisted.checkpoint, true);
  assert.equal(replay.status, 'persisted');
  assert.ok(existsSync(checkpointFile(fixture)));
  const recovered = JSON.parse(readFileSync(checkpointFile(fixture), 'utf8'));
  assert.equal(recovered.signalId, signalA);
  // The receipt is verified, never rewritten.
  assert.equal(readFileSync(first.receiptPath ?? '', 'utf8'), receiptBytes);
});

test('a missing cursor stage is recovered last by the replay', () => {
  const fixture = storageFixture();
  processHostSignal(fixture.runtime, fixture.projectRoot, signalInput(), capturedIo());
  const paths = hostSignalPaths(fixture.runtime, fixture.projectId);
  rmSync(paths.cursor);

  const replay = processHostSignal(
    fixture.runtime,
    fixture.projectRoot,
    signalInput(),
    capturedIo(),
  );
  assert.equal(replay.persisted.cursor, true);
  assert.equal(replay.status, 'persisted');
  assert.equal(readHostSignalCursor(fixture.runtime, fixture.projectId)?.lastSignalId, signalA);
});

test('a missing stored payload is recovered from the identical replay input', () => {
  const fixture = storageFixture();
  processHostSignal(fixture.runtime, fixture.projectRoot, signalInput(), capturedIo());
  const paths = hostSignalPaths(fixture.runtime, fixture.projectId);
  const payloadPath = signalPayloadPath(paths, signalA);
  rmSync(payloadPath);

  const replay = processHostSignal(
    fixture.runtime,
    fixture.projectRoot,
    signalInput(),
    capturedIo(),
  );
  assert.equal(replay.status, 'persisted');
  assert.equal(readFileSync(payloadPath, 'utf8'), signalInput().payloadText);
});

test('a drifted checkpoint is neither claimed unchanged nor overwritten', () => {
  const fixture = storageFixture();
  processHostSignal(fixture.runtime, fixture.projectRoot, signalInput(), capturedIo());
  const drifted = `${JSON.stringify({ schemaVersion: 1, signalId: signalB, receiptPath: '/elsewhere' })}\n`;
  writeFileSync(checkpointFile(fixture), drifted);

  const replay = processHostSignal(
    fixture.runtime,
    fixture.projectRoot,
    signalInput(),
    capturedIo(),
  );
  assert.notEqual(replay.status, 'unchanged');
  assert.equal(replay.status, 'checkpoint-not-persisted');
  assert.equal(replay.persisted.checkpoint, false);
  assert.equal(readFileSync(checkpointFile(fixture), 'utf8'), drifted);
});

test('a drifted stored payload is neither claimed unchanged nor overwritten', () => {
  const fixture = storageFixture();
  processHostSignal(fixture.runtime, fixture.projectRoot, signalInput(), capturedIo());
  const paths = hostSignalPaths(fixture.runtime, fixture.projectId);
  const payloadPath = signalPayloadPath(paths, signalA);
  writeFileSync(payloadPath, 'tampered payload bytes');

  const replay = processHostSignal(
    fixture.runtime,
    fixture.projectRoot,
    signalInput(),
    capturedIo(),
  );
  assert.notEqual(replay.status, 'unchanged');
  assert.equal(replay.status, 'checkpoint-not-persisted');
  assert.equal(readFileSync(payloadPath, 'utf8'), 'tampered payload bytes');
});

test('a cursor advanced past the signal is never regressed by an old replay', () => {
  const fixture = storageFixture();
  processHostSignal(fixture.runtime, fixture.projectRoot, signalInput(), capturedIo());
  const newer = processHostSignal(
    fixture.runtime,
    fixture.projectRoot,
    signalInput({ signalId: signalB, payloadText: '{"trigger":"auto","turn_id":"turn-2"}' }),
    capturedIo(),
  );
  assert.equal(newer.status, 'persisted');

  const replay = processHostSignal(
    fixture.runtime,
    fixture.projectRoot,
    signalInput(),
    capturedIo(),
  );
  assert.equal(replay.status, 'unchanged');
  assert.equal(replay.persisted.receipt, true);
  assert.equal(replay.persisted.checkpoint, true);
  // The old signal cannot re-prove its own cursor write once a newer signal consumed.
  assert.equal(replay.persisted.cursor, false);
  assert.equal(readHostSignalCursor(fixture.runtime, fixture.projectId)?.lastSignalId, signalB);
});

test('a checkpoint with only the workspace tampered is never claimed unchanged', () => {
  for (const [field, value] of [
    ['cwd', '/elsewhere'],
    ['projectId', 'proj_tampered'],
    ['workspaceId', 'ws_tampered'],
  ] as const) {
    const fixture = storageFixture();
    const first = processHostSignal(
      fixture.runtime,
      fixture.projectRoot,
      signalInput(),
      capturedIo(),
    );
    assert.equal(first.status, 'persisted');
    const receipt = JSON.parse(readFileSync(first.receiptPath ?? '', 'utf8'));
    const path = checkpointFile(fixture);
    const checkpoint = JSON.parse(readFileSync(path, 'utf8'));
    checkpoint.workspace = { ...checkpoint.workspace, [field]: value };
    const tampered = `${JSON.stringify(checkpoint, null, 2)}\n`;
    writeFileSync(path, tampered);

    const replay = processHostSignal(
      fixture.runtime,
      fixture.projectRoot,
      signalInput(),
      capturedIo(),
    );
    assert.notEqual(replay.status, 'unchanged', field);
    assert.equal(replay.status, 'checkpoint-not-persisted', field);
    assert.equal(replay.persisted.checkpoint, false, field);
    // Drifted bytes are never overwritten.
    assert.equal(readFileSync(path, 'utf8'), tampered, field);

    // After the drifted artifact is removed, the missing stage recovers with
    // the receipt-bound workspace restored.
    rmSync(path);
    const recovered = processHostSignal(
      fixture.runtime,
      fixture.projectRoot,
      signalInput(),
      capturedIo(),
    );
    assert.equal(recovered.status, 'persisted', field);
    const frozen = JSON.parse(readFileSync(path, 'utf8'));
    assert.deepEqual(frozen.workspace, receipt.workspace, field);
  }
});

interface PointerCheckpoint {
  task: { id: string; [key: string]: unknown };
  handoff: { sessionBase: string; handoffGeneration: number; [key: string]: unknown };
}

test('a checkpoint whose task or handoff pointer identity drifted fails closed', () => {
  const fixture = storageFixture();
  const input = signalInput({
    pointers: {
      task: { id: 'task-bound' },
      handoff: { sessionBase: 'ws-bound', handoffGeneration: 1 },
    },
  });
  const first = processHostSignal(fixture.runtime, fixture.projectRoot, input, capturedIo());
  assert.equal(first.status, 'persisted');
  const path = checkpointFile(fixture);
  const original = JSON.parse(readFileSync(path, 'utf8'));
  assert.equal(original.task.id, 'task-bound');
  assert.equal(original.handoff.sessionBase, 'ws-bound');

  const mutations: Array<(checkpoint: PointerCheckpoint) => void> = [
    (checkpoint) => {
      checkpoint.task = { ...checkpoint.task, id: 'task-other' };
    },
    (checkpoint) => {
      checkpoint.handoff = { ...checkpoint.handoff, sessionBase: 'ws-other' };
    },
    (checkpoint) => {
      checkpoint.handoff = { ...checkpoint.handoff, handoffGeneration: 2 };
    },
  ];
  for (const mutate of mutations) {
    const checkpoint = JSON.parse(readFileSync(path, 'utf8')) as PointerCheckpoint;
    mutate(checkpoint);
    const tampered = `${JSON.stringify(checkpoint, null, 2)}\n`;
    writeFileSync(path, tampered);
    const replay = processHostSignal(fixture.runtime, fixture.projectRoot, input, capturedIo());
    assert.notEqual(replay.status, 'unchanged');
    assert.equal(replay.status, 'checkpoint-not-persisted');
    assert.equal(replay.persisted.checkpoint, false);
    assert.equal(readFileSync(path, 'utf8'), tampered);
    writeFileSync(path, `${JSON.stringify(original, null, 2)}\n`);
  }
});
