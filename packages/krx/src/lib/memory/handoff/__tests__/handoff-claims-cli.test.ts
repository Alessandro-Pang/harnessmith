import assert from 'node:assert/strict';
import { Command } from 'commander';
import { test } from 'vitest';
import { type CapturedIo, capturedIo, elementAt } from '../../../../__tests__/helpers/harness.js';
import {
  type StorageFixture,
  storageFixture,
} from '../../../../__tests__/helpers/memory-storage.js';
import { runCli } from '../../../../cli.js';
import { registerMemoryAutopilotCommands } from '../../../../program/memory/memory-autopilot.js';
import type { CommandRunner } from '../../../../program/types.js';
import { withStorageRead } from '../../storage/storage-transaction.js';
import { readHandoffClaimRow } from '../handoff-claims.js';

/**
 * CLI contract coverage through the real command registration. The program is
 * assembled from `registerMemoryAutopilotCommands` directly so the unrelated
 * backup command tree (currently mid-edit in another workstream) cannot block
 * the handoff contract; option parsing, payload files and actions are the
 * production registration code.
 */
function runMemoryCli(
  fixture: StorageFixture,
  args: string[],
): { exitCode: number; io: CapturedIo } {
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
  const memory = program.command('memory');
  registerMemoryAutopilotCommands(memory, fixture.runtime, io, run);
  program.parse(args, { from: 'user' });
  return { exitCode, io };
}

const sessionBase = 'host-thread-42';

function capture(fixture: StorageFixture, next = 'Continue with the verified step.') {
  const { exitCode, io } = runMemoryCli(fixture, [
    'memory',
    'capture-handoff',
    fixture.projectRoot,
    '--session',
    sessionBase,
    '--title',
    'CLI claim fixture',
    '--objective',
    'Keep the recovery snapshot claimable.',
    '--completed',
    'The first increment was verified.',
    '--next',
    next,
    '--reason',
    'compaction',
    '--json',
  ]);
  assert.equal(exitCode, 0);
  return JSON.parse(elementAt(io.logs, 0));
}

test('capture-handoff writes the schema 2 snapshot and updates the active generation in place', () => {
  const fixture = storageFixture();
  const first = capture(fixture);
  assert.equal(first.version, 2);
  assert.equal(first.action, 'created');
  assert.equal(first.sessionBase, sessionBase);
  assert.equal(first.handoffGeneration, 1);
  const second = capture(fixture, 'Continue with the second verified step.');
  assert.equal(second.action, 'updated');
  assert.equal(second.memoryId, first.memoryId);
  assert.equal(second.handoffGeneration, 1);
  assert.ok(second.revision > first.revision);
});

test('offer/accept/ack/release CLI contract keeps the body owner-only', () => {
  const fixture = storageFixture();
  const captured = capture(fixture);

  const offer = runMemoryCli(fixture, ['memory', 'offer-handoff', fixture.projectRoot, '--json']);
  assert.equal(offer.exitCode, 0);
  const report = JSON.parse(elementAt(offer.io.logs, 0));
  assert.equal(report.mode, 'read-only');
  assert.equal(report.offers.length, 1);
  assert.equal(report.offers[0].memoryId, captured.memoryId);
  assert.equal(report.offers[0].offerable, true);
  assert.ok(!elementAt(offer.io.logs, 0).includes('Keep the recovery snapshot claimable.'));

  const acceptArgs = [
    'memory',
    'accept-handoff',
    fixture.projectRoot,
    '--session',
    sessionBase,
    '--generation',
    '1',
  ];
  const acceptedRun = runMemoryCli(fixture, [...acceptArgs, '--owner', 'owner-a', '--json']);
  assert.equal(acceptedRun.exitCode, 0);
  const accepted = JSON.parse(elementAt(acceptedRun.io.logs, 0));
  assert.equal(accepted.action, 'accepted');
  assert.equal(accepted.claim.state, 'accepted');
  assert.match(accepted.claim.claimId, /^claim_[a-f0-9]{32}$/);
  assert.ok(accepted.body.includes('Keep the recovery snapshot claimable.'));

  // A second owner is rejected without the body.
  assert.throws(
    () => runMemoryCli(fixture, [...acceptArgs, '--owner', 'owner-b', '--json']),
    /claim-held/,
  );

  // Same owner idempotent re-fetch with the stable claimId.
  const retryRun = runMemoryCli(fixture, [
    ...acceptArgs,
    '--owner',
    'owner-a',
    '--claim-id',
    accepted.claim.claimId,
    '--json',
  ]);
  assert.equal(retryRun.exitCode, 0);
  const retry = JSON.parse(elementAt(retryRun.io.logs, 0));
  assert.equal(retry.action, 'unchanged');
  assert.equal(retry.claim.claimId, accepted.claim.claimId);

  const ackArgs = [
    'memory',
    'ack-handoff',
    fixture.projectRoot,
    '--session',
    sessionBase,
    '--generation',
    '1',
  ];
  assert.throws(
    () => runMemoryCli(fixture, [...ackArgs, '--owner', 'owner-b']),
    /claim-owner-mismatch/,
  );
  const ackRun = runMemoryCli(fixture, [...ackArgs, '--owner', 'owner-a', '--json']);
  assert.equal(ackRun.exitCode, 0);
  assert.equal(JSON.parse(elementAt(ackRun.io.logs, 0)).claim.state, 'acknowledged');

  // After ack the offer is no longer offerable, and manual reset reopens it.
  const offerAfter = runMemoryCli(fixture, [
    'memory',
    'offer-handoff',
    fixture.projectRoot,
    '--json',
  ]);
  assert.equal(JSON.parse(elementAt(offerAfter.io.logs, 0)).offers[0].offerable, false);

  const releaseArgs = [
    'memory',
    'release-handoff',
    fixture.projectRoot,
    '--session',
    sessionBase,
    '--generation',
    '1',
  ];
  assert.throws(() => runMemoryCli(fixture, releaseArgs), /release-confirmation-required/);
  const releaseRun = runMemoryCli(fixture, [...releaseArgs, '--reset', '--json']);
  assert.equal(releaseRun.exitCode, 0);
  const released = JSON.parse(elementAt(releaseRun.io.logs, 0));
  assert.equal(released.claim.state, 'released');
  assert.equal(released.reasonCode, 'claim-reset');

  const takeoverRun = runMemoryCli(fixture, [...acceptArgs, '--owner', 'owner-b', '--json']);
  assert.equal(takeoverRun.exitCode, 0);
  const takeover = JSON.parse(elementAt(takeoverRun.io.logs, 0));
  assert.equal(takeover.action, 'accepted');
  assert.equal(takeover.claim.ownerSession, 'owner-b');
  withStorageRead(fixture.runtime, fixture.projectRoot, (db) => {
    assert.equal(readHandoffClaimRow(db, sessionBase, 1)?.owner_session, 'owner-b');
  });
});

test('accept-handoff rejects an unknown generation without creating a claim', () => {
  const fixture = storageFixture();
  capture(fixture);
  assert.throws(
    () =>
      runMemoryCli(fixture, [
        'memory',
        'accept-handoff',
        fixture.projectRoot,
        '--session',
        sessionBase,
        '--generation',
        '9',
        '--owner',
        'owner-a',
      ]),
    /handoff-not-found/,
  );
  withStorageRead(fixture.runtime, fixture.projectRoot, (db) => {
    assert.equal(readHandoffClaimRow(db, sessionBase, 9), undefined);
  });
});

test('the real krx entrypoint registers the claim commands end to end', () => {
  const fixture = storageFixture();
  const captureIo = capturedIo();
  assert.equal(
    runCli(
      [
        'memory',
        'capture-handoff',
        fixture.projectRoot,
        '--session',
        sessionBase,
        '--title',
        'Entrypoint fixture',
        '--objective',
        'Verify the real CLI wiring.',
        '--completed',
        'Registration verified.',
        '--next',
        'Continue with the claim protocol.',
        '--reason',
        'manual',
        '--json',
      ],
      { runtime: fixture.runtime, io: captureIo },
    ),
    0,
  );
  const offerIo = capturedIo();
  assert.equal(
    runCli(['memory', 'offer-handoff', fixture.projectRoot, '--json'], {
      runtime: fixture.runtime,
      io: offerIo,
    }),
    0,
  );
  assert.equal(JSON.parse(elementAt(offerIo.logs, 0)).offers.length, 1);
  const acceptIo = capturedIo();
  assert.equal(
    runCli(
      [
        'memory',
        'accept-handoff',
        fixture.projectRoot,
        '--session',
        sessionBase,
        '--generation',
        '1',
        '--owner',
        'entrypoint-owner',
        '--json',
      ],
      { runtime: fixture.runtime, io: acceptIo },
    ),
    0,
  );
  const accepted = JSON.parse(elementAt(acceptIo.logs, 0));
  assert.equal(accepted.action, 'accepted');
  assert.ok(accepted.body.includes('Verify the real CLI wiring.'));
});
