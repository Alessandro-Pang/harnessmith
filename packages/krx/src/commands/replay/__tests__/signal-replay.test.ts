import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { test } from 'vitest';
import { type CapturedIo, capturedIo, elementAt } from '../../../__tests__/helpers/harness.js';
import { type StorageFixture, storageFixture } from '../../../__tests__/helpers/memory-storage.js';
import { evaluateSignalReplay } from '../../../lib/replay/signal-replay.js';
import {
  registerHostSignalCommands,
  registerReplayCommands,
} from '../../../program/replay/replay.js';
import type { CommandRunner } from '../../../program/types.js';
import { verifySignalReplay } from '../host-signal.js';

const identity = {
  path: '/tmp/signal.json',
  digest: `sha256:${'b'.repeat(64)}`,
  commandExact: 'krx host signal . --stdin --json',
};

test('signal replay classification: only identical path/command/digest replays are unchanged', () => {
  const fresh = evaluateSignalReplay({ signalId: 'sig_x', previous: null, next: identity });
  assert.equal(fresh.result, 'ready');
  assert.equal(fresh.decision, 'execute');
  assert.equal(fresh.reasonCode, 'new-signal-ready');

  const identical = evaluateSignalReplay({
    signalId: 'sig_x',
    previousSignalId: 'sig_x',
    previous: identity,
    next: identity,
  });
  assert.equal(identical.result, 'verified');
  assert.equal(identical.decision, 'skip-duplicate');
  assert.equal(identical.reasonCode, 'duplicate-signal-state-proven');

  const drifts = [
    [{ ...identity, digest: `sha256:${'c'.repeat(64)}` }, 'signal-payload-drift'],
    [{ ...identity, commandExact: 'krx host signal . --other' }, 'signal-command-drift'],
    [{ ...identity, path: '/tmp/moved.json' }, 'signal-path-drift'],
  ] as const;
  for (const [next, reasonCode] of drifts) {
    const report = evaluateSignalReplay({
      signalId: 'sig_x',
      previousSignalId: 'sig_x',
      previous: identity,
      next,
    });
    assert.equal(report.result, 'inconclusive');
    assert.equal(report.decision, 'new-payload-required');
    assert.equal(report.reasonCode, reasonCode);
  }

  // A different signal identity is a new mutation, not a replay.
  const other = evaluateSignalReplay({
    signalId: 'sig_y',
    previousSignalId: 'sig_x',
    previous: identity,
    next: identity,
  });
  assert.equal(other.decision, 'execute');

  assert.throws(
    () =>
      evaluateSignalReplay({
        signalId: 'sig_x',
        previous: null,
        next: { ...identity, digest: 'md5:short' },
      }),
    /digest/,
  );
});

test('replay signal is a read-only classifier with a bounded payload file', () => {
  const fixture = storageFixture();
  const payload = join(fixture.root, 'signal-replay.json');
  writeFileSync(
    payload,
    JSON.stringify({
      signalId: 'sig_x',
      previousSignalId: 'sig_x',
      previous: identity,
      next: identity,
    }),
  );
  const io = capturedIo();
  const report = verifySignalReplay(payload, { json: true }, io);
  assert.equal(report.decision, 'skip-duplicate');
  assert.equal(JSON.parse(elementAt(io.logs, 0)).mode, 'verify-only');
  assert.throws(() => verifySignalReplay('', {}, capturedIo()), /payload-file/);
});

function runHostCli(fixture: StorageFixture, args: string[]): { exitCode: number; io: CapturedIo } {
  const io = capturedIo();
  let exitCode = 0;
  const run: CommandRunner =
    (operation) =>
    (...args2) => {
      const result = operation(...args2);
      exitCode = typeof result === 'number' && Number.isInteger(result) ? result : 0;
    };
  const program = new Command()
    .name('krx')
    .exitOverride()
    .configureOutput({
      writeOut: (value) => io.log(value.trimEnd()),
      writeErr: (value) => io.error(value.trimEnd()),
    });
  registerReplayCommands(program, io, run);
  registerHostSignalCommands(program, fixture.runtime, io, run);
  program.parse(args, { from: 'user' });
  return { exitCode, io };
}

test('host signal CLI: persisted → unchanged replay → drift exit codes are honest', () => {
  const fixture = storageFixture();
  const envelope = join(fixture.root, 'envelope.json');
  writeFileSync(
    envelope,
    JSON.stringify({
      event: 'PreCompact',
      payload: { trigger: 'auto', turn_id: 'turn-1' },
    }),
  );
  const args = [
    'host',
    'signal',
    fixture.projectRoot,
    '--payload-file',
    envelope,
    '--command-exact',
    'krx host signal . --stdin --json',
    '--json',
  ];
  const first = runHostCli(fixture, args);
  assert.equal(first.exitCode, 0);
  const persisted = JSON.parse(elementAt(first.io.logs, 0));
  assert.equal(persisted.status, 'persisted');

  const replay = runHostCli(fixture, args);
  assert.equal(replay.exitCode, 0);
  assert.equal(JSON.parse(elementAt(replay.io.logs, 0)).status, 'unchanged');

  // Same payload file path but a changed command line: drift, exit 2, no mutation.
  const drift = runHostCli(fixture, [
    'host',
    'signal',
    fixture.projectRoot,
    '--payload-file',
    envelope,
    '--command-exact',
    'krx host signal . --changed',
    '--json',
  ]);
  assert.equal(drift.exitCode, 2);
  assert.equal(JSON.parse(elementAt(drift.io.logs, 0)).status, 'new-payload-required');

  // Unwritable storage: exit 1 with guided status, never a fake success.
  const blockedFixture = storageFixture();
  mkdirSync(blockedFixture.runtime.stateRoot, { recursive: true });
  writeFileSync(join(blockedFixture.runtime.stateRoot, 'host-signals'), 'occupied');
  const otherEnvelope = join(blockedFixture.root, 'other-envelope.json');
  writeFileSync(
    otherEnvelope,
    JSON.stringify({
      event: 'SessionEnd',
      payload: { reason: 'other' },
      commandExact: 'krx host signal . --stdin --json',
    }),
  );
  const blocked = runHostCli(blockedFixture, [
    'host',
    'signal',
    blockedFixture.projectRoot,
    '--payload-file',
    otherEnvelope,
    '--json',
  ]);
  assert.equal(blocked.exitCode, 1);
  const blockedResult = JSON.parse(elementAt(blocked.io.logs, 0));
  assert.equal(blockedResult.status, 'checkpoint-not-persisted');
  assert.ok(blockedResult.guidance);
});

test('host signal CLI persists Codex-shaped SessionEnd envelopes', () => {
  const fixture = storageFixture();
  const stdin = JSON.stringify({
    session_id: 'thr_777',
    transcript_path: null,
    cwd: fixture.projectRoot,
    hook_event_name: 'SessionEnd',
    reason: 'other',
  });
  // The registration reads fd 0 only with --stdin; exercise the mapping through
  // the payload-file envelope path for determinism in unit tests.
  const envelope = join(fixture.root, 'codex-envelope.json');
  writeFileSync(
    envelope,
    JSON.stringify({
      event: 'SessionEnd',
      payload: JSON.parse(stdin),
      commandExact: '"node" "krx.mjs" host signal . --stdin --json',
      host: { session: 'thr_777', transcriptPath: null },
      cwd: fixture.projectRoot,
    }),
  );
  const result = runHostCli(fixture, [
    'host',
    'signal',
    fixture.projectRoot,
    '--payload-file',
    envelope,
    '--json',
  ]);
  assert.equal(result.exitCode, 0);
  const persisted = JSON.parse(elementAt(result.io.logs, 0));
  assert.equal(persisted.status, 'persisted');
  assert.equal(persisted.signalId.length, 'sig_'.length + 32);
});
