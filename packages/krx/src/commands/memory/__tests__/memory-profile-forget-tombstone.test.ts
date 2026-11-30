import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import {
  type CapturedIo,
  capturedIo,
  elementAt,
  harnessRuntime,
} from '../../../__tests__/helpers/harness.js';
import { globalStorageFixture } from '../../../__tests__/helpers/memory-storage.js';
import { runCli } from '../../../cli.js';
import { syncStateRoot } from '../../../lib/backup/sync/sync-contract.js';
import { readDeletionControl } from '../../../lib/backup/sync/sync-controls.js';
import { canonicalJsonFile } from '../../../lib/memory/storage/canonical-json.js';
import { openStorageDb } from '../../../lib/memory/storage/storage-db.js';
import type { Runtime } from '../../../types.js';

/**
 * CLI wiring contract for `memory forget-profile`: the command must keep the
 * same stable profile-key tombstone as `backup forget apply`, written in the
 * same storage transaction as the deletion, so an old global bundle can never
 * resurrect the entry through sync or restore. Real CLI dispatch and real
 * exported bundles only; no hand-built deletion-control rows.
 */
const profileKey = 'communication.language';
const profileValue = 'Always answer in Chinese';

function cli(runtime: Runtime, args: string[]): { code: number; io: CapturedIo } {
  const io = capturedIo();
  const code = runCli(args, { runtime, io });
  return { code, io };
}

function jsonLog(io: CapturedIo, index = 0) {
  return JSON.parse(elementAt(io.logs, index));
}

function seedProfileViaCli(runtime: Runtime): string {
  const { code, io } = cli(runtime, [
    'memory',
    'reconcile-profile',
    '--key',
    profileKey,
    '--conclusion',
    profileValue,
    '--evidence',
    'explicit',
    '--confidence',
    'high',
    '--json',
  ]);
  assert.equal(code, 0);
  assert.equal(jsonLog(io).action, 'created');
  const db = openStorageDb(runtime.memoryHome, { readOnly: true });
  try {
    const row = db
      .prepare('SELECT content_digest FROM profile_entries WHERE key = ? LIMIT 1')
      .get(profileKey) as { content_digest: string };
    return row.content_digest;
  } finally {
    db.close();
  }
}

function profileCount(runtime: Runtime): number {
  const db = openStorageDb(runtime.memoryHome, { readOnly: true });
  try {
    return (db.prepare('SELECT COUNT(*) AS total FROM profile_entries').get() as { total: number })
      .total;
  } finally {
    db.close();
  }
}

function profileTombstone(runtime: Runtime) {
  const db = openStorageDb(runtime.memoryHome, { readOnly: true });
  try {
    return readDeletionControl(db, 'global', profileKey);
  } finally {
    db.close();
  }
}

function forgetViaCli(runtime: Runtime): { code: number; io: CapturedIo } {
  return cli(runtime, ['memory', 'forget-profile', '--key', profileKey, '--json']);
}

function syncPlanViaCli(runtime: Runtime, bundle: string) {
  const { code, io } = cli(runtime, ['backup', 'sync-global', bundle, '--json']);
  assert.equal(code, 0);
  return jsonLog(io);
}

function syncApplyViaCli(
  runtime: Runtime,
  bundle: string,
  proposalId: string,
): { code: number; io: CapturedIo } {
  return cli(runtime, [
    'backup',
    'sync-global',
    bundle,
    '--proposal',
    proposalId,
    '--yes',
    '--json',
  ]);
}

function hasDeletionConflict(proposal: { conflicts: Array<{ reasonCode: string }> }): boolean {
  return proposal.conflicts.some((conflict) => conflict.reasonCode === 'deletion-conflict');
}

test('CLI forget-profile tombstones the key so an old global bundle cannot resurrect it via sync', () => {
  const { runtime: target, root } = globalStorageFixture();
  const digest = seedProfileViaCli(target);
  const oldBundle = join(root, 'old-global-bundle');
  assert.equal(
    cli(target, ['backup', 'export-global', '--output', oldBundle, '--include-profile', '--json'])
      .code,
    0,
  );

  const forgotten = forgetViaCli(target);
  assert.equal(forgotten.code, 0);
  assert.equal(jsonLog(forgotten.io).action, 'updated');
  assert.equal(profileCount(target), 0);

  // The same authorized non-body tombstone as backup forget apply: stable key,
  // deleted digest and plan authorization, never the profile value itself.
  const control = profileTombstone(target);
  assert.ok(control, 'CLI forget must keep a profile tombstone in deletion_controls');
  assert.equal(control.content_digest, digest);
  assert.equal(control.typed_identity, '{"kind":"profile"}');
  assert.match(control.control_id, /^ctl_[a-f0-9]{32}$/);
  assert.match(control.proposal_id, /^sha256:[a-f0-9]{64}$/);
  assert.match(control.control_digest, /^sha256:[a-f0-9]{64}$/);
  assert.ok(!JSON.stringify(control).includes(profileValue));

  // Without a trusted base the old bundle would be an initial-adoption revival;
  // the tombstone must turn it into a named deletion-conflict instead.
  const replan = syncPlanViaCli(target, oldBundle);
  assert.ok(hasDeletionConflict(replan), 'old bundle sync must report deletion-conflict');
  assert.throws(() => syncApplyViaCli(target, oldBundle, replan.proposalId), /deletion-conflict/);
  assert.equal(profileCount(target), 0);

  // The CLI-written tombstone travels in a default global bundle and ingests
  // idempotently on a third device, which then also refuses the old bundle.
  const tombstoneBundle = join(root, 'tombstone-bundle');
  assert.equal(
    cli(target, ['backup', 'export-global', '--output', tombstoneBundle, '--json']).code,
    0,
  );
  const deviceC = harnessRuntime(join(root, 'device-c'));
  const ingestPlan = syncPlanViaCli(deviceC, tombstoneBundle);
  assert.equal(ingestPlan.controls.profileEntries.length, 1);
  const ingested = syncApplyViaCli(deviceC, tombstoneBundle, ingestPlan.proposalId);
  assert.equal(ingested.code, 0);
  assert.equal(jsonLog(ingested.io).controls.status, 'ingested');
  const replayPlan = syncPlanViaCli(deviceC, tombstoneBundle);
  assert.equal(replayPlan.controls.action, 'already-ingested');
  const replay = syncApplyViaCli(deviceC, tombstoneBundle, replayPlan.proposalId);
  assert.equal(replay.code, 0);
  assert.equal(jsonLog(replay.io).controls.status, 'already-ingested');
  const revivalPlan = syncPlanViaCli(deviceC, oldBundle);
  assert.ok(hasDeletionConflict(revivalPlan), 'third device must refuse the old bundle');
  assert.throws(
    () => syncApplyViaCli(deviceC, oldBundle, revivalPlan.proposalId),
    /deletion-conflict/,
  );
  assert.equal(profileCount(deviceC), 0);
});

test('CLI forget-profile blocks old-bundle restore and repeated forget stays idempotent', () => {
  const { runtime: source, root } = globalStorageFixture();
  seedProfileViaCli(source);
  const oldBundle = join(root, 'old-global-bundle');
  assert.equal(
    cli(source, ['backup', 'export-global', '--output', oldBundle, '--include-profile', '--json'])
      .code,
    0,
  );

  const target = harnessRuntime(join(root, 'device-b'));
  const firstPlan = syncPlanViaCli(target, oldBundle);
  assert.deepEqual(firstPlan.conflicts, []);
  const firstApply = syncApplyViaCli(target, oldBundle, firstPlan.proposalId);
  assert.equal(firstApply.code, 0);
  assert.equal(jsonLog(firstApply.io).status, 'complete');
  assert.equal(profileCount(target), 1);

  const forgotten = forgetViaCli(target);
  assert.equal(forgotten.code, 0);
  assert.equal(jsonLog(forgotten.io).action, 'updated');
  assert.equal(profileCount(target), 0);
  const control = profileTombstone(target);
  assert.ok(control, 'CLI forget must keep a profile tombstone in deletion_controls');

  // Restore classifies without a trusted base: only the local tombstone can
  // stop the revival, and the apply must fail closed with zero writes.
  const restorePlan = cli(target, ['backup', 'restore', oldBundle, '--global', '--json']);
  assert.equal(restorePlan.code, 0);
  const proposal = jsonLog(restorePlan.io);
  assert.ok(hasDeletionConflict(proposal), 'old bundle restore must report deletion-conflict');
  assert.throws(
    () =>
      cli(target, [
        'backup',
        'restore',
        oldBundle,
        '--global',
        '--proposal',
        proposal.proposalId,
        '--yes',
        '--json',
      ]),
    /Restore has conflicts: .*deletion-conflict/,
  );
  assert.equal(profileCount(target), 0);

  // Sync names the same deletion-conflict even though a trusted base exists.
  const replan = syncPlanViaCli(target, oldBundle);
  assert.ok(hasDeletionConflict(replan), 'old bundle sync must report deletion-conflict');
  assert.throws(() => syncApplyViaCli(target, oldBundle, replan.proposalId), /deletion-conflict/);
  assert.equal(profileCount(target), 0);

  // Repeating the CLI forget is unchanged and never rewrites the tombstone.
  const again = forgetViaCli(target);
  assert.equal(again.code, 0);
  assert.equal(jsonLog(again.io).action, 'unchanged');
  assert.deepEqual(profileTombstone(target), control);
  assert.equal(profileCount(target), 0);
});

test('CLI forget-profile fails closed on recovery-required conflicts without a half deletion', () => {
  const { runtime } = globalStorageFixture();
  seedProfileViaCli(runtime);
  // A real staging copy carrying the profile identity whose journal cannot be
  // read: the forget plan must block with recovery-required before any write.
  const staging = join(syncStateRoot(runtime.stateRoot), 'staging', 'broken-copy');
  mkdirSync(staging, { recursive: true });
  writeFileSync(
    join(staging, 'proposal.json'),
    canonicalJsonFile({ records: [{ key: `profile:${profileKey}` }] }),
  );
  const journalDir = join(syncStateRoot(runtime.stateRoot), 'journal');
  mkdirSync(journalDir, { recursive: true });
  writeFileSync(join(journalDir, 'broken-copy.json'), '{broken');

  assert.throws(() => forgetViaCli(runtime), /recovery-required/);
  assert.equal(profileCount(runtime), 1);
  assert.equal(profileTombstone(runtime), undefined);
});
