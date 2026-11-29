import assert from 'node:assert/strict';
import { test, vi } from 'vitest';
import { processHostSignal } from '../lib/host/host-signal.js';
import type { HostSignalInput } from '../lib/host/host-signal-contract.js';
import { capturedIo } from './helpers/harness.js';
import { storageFixture } from './helpers/memory-storage.js';

/**
 * Deterministic fault injection for the replay re-check under the store lock:
 * the first receipt read (pre-lock short circuit) sees no concurrent writer,
 * the second read (inside the lock) sees the receipt that "appeared" meanwhile.
 */
let raceMode = false;
let raceReads = 0;
vi.mock('../lib/host/host-signal-store.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../lib/host/host-signal-store.js')>();
  return {
    ...original,
    readHostSignalReceipt: (...args: Parameters<typeof original.readHostSignalReceipt>) => {
      if (raceMode) {
        raceReads += 1;
        if (raceReads === 1) return null;
      }
      return original.readHostSignalReceipt(...args);
    },
  };
});

const signalId = `sig_${'b'.repeat(32)}`;

function signalInput(): HostSignalInput {
  return {
    signalId,
    event: 'PreCompact',
    payloadText: '{"trigger":"auto","turn_id":"turn-race"}',
    payloadPath: '/tmp/race-envelope.json',
    commandExact: 'krx host signal . --payload-file signal.json --json',
  };
}

test('a receipt appearing between the short circuit and the lock is an unchanged replay', () => {
  const fixture = storageFixture();
  const first = processHostSignal(
    fixture.runtime,
    fixture.projectRoot,
    signalInput(),
    capturedIo(),
  );
  assert.equal(first.status, 'persisted');

  raceMode = true;
  raceReads = 0;
  try {
    const io = capturedIo();
    const raced = processHostSignal(fixture.runtime, fixture.projectRoot, signalInput(), io, {
      json: true,
    });
    assert.equal(raced.status, 'unchanged');
    assert.equal(raced.action, 'unchanged');
    assert.equal(raced.reasonCode, 'duplicate-signal-state-proven');
    assert.deepEqual(raced.persisted, { receipt: true, checkpoint: true, cursor: true });
    assert.ok(raceReads >= 2);
    assert.equal(JSON.parse(io.logs[0] ?? '').status, 'unchanged');
  } finally {
    raceMode = false;
  }
});
