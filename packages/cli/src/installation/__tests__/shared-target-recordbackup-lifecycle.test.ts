import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { beforeEach, onTestFinished, test, vi } from 'vitest';

const removal = vi.hoisted(() => ({ failOnce: new Set<string>() }));

vi.mock('../../shared/files.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../shared/files.js')>();
  return {
    ...actual,
    removeExact(path: string) {
      // Fail a single call so the operation aborts mid-batch, then let rollback's own
      // removeExact succeed; a persistent failure would block snapshot restoration itself.
      if (removal.failOnce.has(path)) {
        removal.failOnce.delete(path);
        throw new Error(`injected cleanup failure: ${path}`);
      }
      actual.removeExact(path);
    },
  };
});

import { elementAt } from '../../../../krx/src/__tests__/helpers/harness.js';
import { createAdapter } from '../../adapters/adapters.js';
import type { Adapter } from '../../shared/types.js';
import { installAll } from '../install/install.js';
import { restoreAll } from '../lifecycle/lifecycle.js';
import { readInstallRecord } from '../records/records.js';

/**
 * Shared-preimage hand-off when the surviving peer has a recordBackup chain. Restore reactivates
 * the direct recordBackup and replaces the current record, so the leaving bottom owner's preimage
 * must be parked on the layer that unwinds last, never on the current record that restore discards.
 * A current layer with its own intermediate backup keeps it while the deeper preimage is parked
 * below. Batch ownership and no-recordBackup adoption live in shared-target-batch-lifecycle.test.ts.
 */
function fixture(prefix: string) {
  const root = mkdtempSync(join(tmpdir(), prefix));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const env = {
    ...process.env,
    HOME: root,
    HARNESS_MEMORY_HOME: join(root, 'memory'),
    HARNESS_PERSONAL_HOME: join(root, 'personal'),
    HARNESS_REPOSITORY_ROOT: join(root, 'repositories'),
    HARNESS_OWNER: 'shared-recordbackup-test',
  };
  delete (env as NodeJS.ProcessEnv).HARNESS_HOME;
  delete (env as NodeJS.ProcessEnv).HARNESS_STATE_HOME;
  return { root, env };
}

function pair(env: NodeJS.ProcessEnv) {
  return {
    first: createAdapter('antigravity', { env }),
    second: createAdapter('antigravity-cli', { env }),
  };
}

function sharedTarget(adapter: Adapter): string {
  return elementAt(adapter.outputs, 0).path;
}

function backupsBeside(target: string): string[] {
  return readdirSync(dirname(target)).filter((name) => name.startsWith('AGENTS.md.backup-'));
}

const PREIMAGE = 'original personal rules\n';

function seedPreimage(target: string): void {
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, PREIMAGE);
}

/**
 * A repeated peer install keeps a recordBackup while its current output has no backup
 * (identical managed content). The leaving bottom owner's preimage must be parked on the
 * layer that restore reactivates, not on the current record that restore replaces.
 */
function repeatedPeer(env: NodeJS.ProcessEnv) {
  const { first, second } = pair(env);
  const target = sharedTarget(first);
  seedPreimage(target);
  installAll([first], { env, noInitGlobal: true, force: true });
  installAll([second], { env, noInitGlobal: true, peers: [first] });
  installAll([second], { env, noInitGlobal: true, peers: [first] });
  const preimageBackup = elementAt(readInstallRecord(first)?.outputs ?? [], 0).backup as string;
  assert.ok(preimageBackup, 'the first installer backs up the user preimage');
  assert.equal(elementAt(readInstallRecord(second)?.outputs ?? [], 0).backup, null);
  assert.ok(
    readInstallRecord(second)?.recordBackup,
    'the repeated peer install keeps a recordBackup',
  );
  return { first, second, target, preimageBackup };
}

beforeEach(() => {
  removal.failOnce.clear();
});

test('batch restore parks the preimage on the peer recordBackup layer, not the current record (owner-first)', () => {
  const { env } = fixture('kyrbis-batch-restore-recordbackup-owner-first-');
  const { first, second, target, preimageBackup } = repeatedPeer(env);
  const recordBackup = readInstallRecord(second)?.recordBackup as string;

  restoreAll([first, second]);

  assert.match(
    readFileSync(target, 'utf8'),
    /managed-by: kyrbis/,
    'the current layer keeps identical managed content; the preimage is not restored yet',
  );
  assert.equal(existsSync(first.record), false);
  const reactivated = readInstallRecord(second);
  assert.ok(reactivated, 'the peer previous record is reactivated');
  assert.equal(reactivated?.recordBackup, null);
  assert.equal(
    elementAt(reactivated?.outputs ?? [], 0).backup,
    preimageBackup,
    'the preimage is parked on the reactivated layer, not orphaned',
  );
  assert.equal(existsSync(recordBackup), false, 'the recordBackup became the active record');

  restoreAll([second]);
  assert.equal(
    readFileSync(target, 'utf8'),
    PREIMAGE,
    'the final restore returns the user preimage',
  );
  assert.deepEqual(backupsBeside(target), [], 'no backup may be orphaned');
  assert.equal(existsSync(second.record), false);
});

test('batch restore parks the preimage on the peer recordBackup layer, not the current record (peer-first)', () => {
  const { env } = fixture('kyrbis-batch-restore-recordbackup-peer-first-');
  const { first, second, target, preimageBackup } = repeatedPeer(env);

  restoreAll([second, first]);

  assert.match(readFileSync(target, 'utf8'), /managed-by: kyrbis/);
  assert.equal(existsSync(first.record), false);
  const reactivated = readInstallRecord(second);
  assert.ok(reactivated);
  assert.equal(elementAt(reactivated?.outputs ?? [], 0).backup, preimageBackup);

  restoreAll([second]);
  assert.equal(readFileSync(target, 'utf8'), PREIMAGE);
  assert.deepEqual(backupsBeside(target), []);
  assert.equal(existsSync(second.record), false);
});

test('batch restore keeps the intermediate backup and parks the preimage on the recordBackup layer (owner-first)', () => {
  const { env } = fixture('kyrbis-batch-restore-intermediate-recordbackup-');
  const { first, second } = pair(env);
  const target = sharedTarget(first);
  seedPreimage(target);
  installAll([first], { env, noInitGlobal: true, force: true });
  installAll([second], { env, noInitGlobal: true, peers: [first] });
  writeFileSync(target, 'user edited rules\n');
  installAll([second], { env, noInitGlobal: true, force: true, peers: [first] });
  const preimageBackup = elementAt(readInstallRecord(first)?.outputs ?? [], 0).backup as string;
  const intermediate = elementAt(readInstallRecord(second)?.outputs ?? [], 0).backup as string;
  assert.ok(preimageBackup);
  assert.ok(intermediate, 'the repeated peer install backs up the intermediate edit');
  assert.ok(readInstallRecord(second)?.recordBackup);

  restoreAll([first, second]);

  assert.equal(
    readFileSync(target, 'utf8'),
    'user edited rules\n',
    'the intermediate layer is restored in place, never deleted',
  );
  assert.equal(existsSync(first.record), false);
  assert.equal(existsSync(intermediate), false, 'the intermediate backup is consumed');
  const reactivated = readInstallRecord(second);
  assert.ok(reactivated);
  assert.equal(
    elementAt(reactivated?.outputs ?? [], 0).backup,
    preimageBackup,
    'the bottom preimage is parked on the reactivated layer even though the current layer had a backup',
  );

  restoreAll([second], { force: true });
  assert.equal(readFileSync(target, 'utf8'), PREIMAGE);
  assert.deepEqual(backupsBeside(target), []);
});

test('batch restore keeps the intermediate backup and parks the preimage on the recordBackup layer (peer-first)', () => {
  const { env } = fixture('kyrbis-batch-restore-intermediate-recordbackup-peer-first-');
  const { first, second } = pair(env);
  const target = sharedTarget(first);
  seedPreimage(target);
  installAll([first], { env, noInitGlobal: true, force: true });
  installAll([second], { env, noInitGlobal: true, peers: [first] });
  writeFileSync(target, 'user edited rules\n');
  installAll([second], { env, noInitGlobal: true, force: true, peers: [first] });
  const preimageBackup = elementAt(readInstallRecord(first)?.outputs ?? [], 0).backup as string;

  restoreAll([second, first]);

  assert.equal(readFileSync(target, 'utf8'), 'user edited rules\n');
  assert.equal(existsSync(first.record), false);
  const reactivated = readInstallRecord(second);
  assert.ok(reactivated);
  assert.equal(elementAt(reactivated?.outputs ?? [], 0).backup, preimageBackup);

  restoreAll([second], { force: true });
  assert.equal(readFileSync(target, 'utf8'), PREIMAGE);
  assert.deepEqual(backupsBeside(target), []);
});

test('batch restore parks the preimage on the bottom of a deeper recordBackup chain', () => {
  const { env } = fixture('kyrbis-batch-restore-deep-chain-');
  const { first, second } = pair(env);
  const target = sharedTarget(first);
  seedPreimage(target);
  installAll([first], { env, noInitGlobal: true, force: true });
  installAll([second], { env, noInitGlobal: true, peers: [first] });
  installAll([second], { env, noInitGlobal: true, peers: [first] });
  installAll([second], { env, noInitGlobal: true, peers: [first] });
  const preimageBackup = elementAt(readInstallRecord(first)?.outputs ?? [], 0).backup as string;
  assert.ok(preimageBackup);

  restoreAll([first, second]);
  assert.match(readFileSync(target, 'utf8'), /managed-by: kyrbis/);
  assert.equal(existsSync(first.record), false);

  // Two more layers remain; the preimage must sit on the bottom one, not the reactivated top.
  restoreAll([second]);
  assert.match(readFileSync(target, 'utf8'), /managed-by: kyrbis/);
  assert.ok(
    elementAt(readInstallRecord(second)?.outputs ?? [], 0).backup,
    'the bottom layer holds the preimage after the intermediate layer unwinds',
  );
  restoreAll([second]);
  assert.equal(readFileSync(target, 'utf8'), PREIMAGE);
  assert.deepEqual(backupsBeside(target), []);
  assert.equal(existsSync(second.record), false);
});

test('a damaged deeper recordBackup fails the transfer closed and rolls back the whole batch', () => {
  const { env } = fixture('kyrbis-batch-restore-damaged-deep-chain-');
  const { first, second } = pair(env);
  const target = sharedTarget(first);
  seedPreimage(target);
  installAll([first], { env, noInitGlobal: true, force: true });
  installAll([second], { env, noInitGlobal: true, peers: [first] });
  installAll([second], { env, noInitGlobal: true, peers: [first] });
  installAll([second], { env, noInitGlobal: true, peers: [first] });
  const preimageBackup = elementAt(readInstallRecord(first)?.outputs ?? [], 0).backup as string;
  // Damage the bottom layer, two recordBackups down: preflight only reads the direct backup,
  // so the transfer's own strict chain descent must reject it before writing anything.
  const direct = readInstallRecord(second)?.recordBackup as string;
  const bottom = (JSON.parse(readFileSync(direct, 'utf8')) as { recordBackup: string })
    .recordBackup;
  const firstRecordBefore = readFileSync(first.record, 'utf8');
  const secondRecordBefore = readFileSync(second.record, 'utf8');
  const targetBefore = readFileSync(target, 'utf8');
  writeFileSync(bottom, '{ damaged json');

  assert.throws(() => restoreAll([first, second]), /Invalid installation record/i);

  assert.equal(readFileSync(target, 'utf8'), targetBefore);
  assert.equal(readFileSync(preimageBackup, 'utf8'), PREIMAGE);
  assert.equal(readFileSync(first.record, 'utf8'), firstRecordBefore);
  assert.equal(readFileSync(second.record, 'utf8'), secondRecordBefore);
  assert.equal(
    readFileSync(bottom, 'utf8'),
    '{ damaged json',
    'the damaged layer is left in place',
  );
});

test('a mid-batch restore failure rolls back the preimage parked on the peer recordBackup', () => {
  const { env } = fixture('kyrbis-batch-restore-recordbackup-crash-');
  const { first, second, target, preimageBackup } = repeatedPeer(env);
  const recordBackup = readInstallRecord(second)?.recordBackup as string;
  const firstRecordBefore = readFileSync(first.record, 'utf8');
  const secondRecordBefore = readFileSync(second.record, 'utf8');
  const recordBackupBefore = readFileSync(recordBackup, 'utf8');
  const targetBefore = readFileSync(target, 'utf8');
  const backupBefore = readFileSync(preimageBackup, 'utf8');

  removal.failOnce.add(second.record);
  assert.throws(() => restoreAll([first, second]), /injected cleanup failure/);

  assert.equal(readFileSync(target, 'utf8'), targetBefore, 'the managed file must be back');
  assert.equal(
    readFileSync(preimageBackup, 'utf8'),
    backupBefore,
    'the preimage backup must be back',
  );
  assert.equal(readFileSync(first.record, 'utf8'), firstRecordBefore);
  assert.equal(readFileSync(second.record, 'utf8'), secondRecordBefore);
  assert.equal(
    readFileSync(recordBackup, 'utf8'),
    recordBackupBefore,
    'the parked preimage reference on the recordBackup must be rolled back too',
  );
  assert.equal(elementAt(readInstallRecord(second)?.outputs ?? [], 0).backup, null);
});
