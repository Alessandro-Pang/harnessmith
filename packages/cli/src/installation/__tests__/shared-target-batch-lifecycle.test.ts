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
import { restoreAll, uninstallAll } from '../lifecycle/lifecycle.js';
import { readInstallRecord } from '../records/records.js';

/**
 * Batch lifecycle coverage for shared canonical targets: ownership and the final
 * restore/delete must be computed across the whole batch, never per adapter in isolation.
 * Single-adapter peer retention lives in shared-target-lifecycle.test.ts.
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
    HARNESS_OWNER: 'shared-batch-test',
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

beforeEach(() => {
  removal.failOnce.clear();
});

test('batch uninstall returns the user preimage when the backup owner is processed first', () => {
  const { env } = fixture('kyrbis-batch-uninstall-owner-first-');
  const { first, second } = pair(env);
  const target = sharedTarget(first);
  seedPreimage(target);

  installAll([first, second], { env, noInitGlobal: true, force: true });
  assert.ok(elementAt(readInstallRecord(first)?.outputs ?? [], 0).backup);
  assert.equal(elementAt(readInstallRecord(second)?.outputs ?? [], 0).backup, null);

  uninstallAll([first, second]);

  assert.equal(readFileSync(target, 'utf8'), PREIMAGE, 'the user preimage must never be deleted');
  assert.deepEqual(backupsBeside(target), [], 'no backup may be orphaned');
  assert.equal(existsSync(first.record), false);
  assert.equal(existsSync(second.record), false);
});

test('batch uninstall returns the user preimage when the non-backup peer is processed first', () => {
  const { env } = fixture('kyrbis-batch-uninstall-peer-first-');
  const { first, second } = pair(env);
  const target = sharedTarget(first);
  seedPreimage(target);

  installAll([first, second], { env, noInitGlobal: true, force: true });
  uninstallAll([second, first]);

  assert.equal(readFileSync(target, 'utf8'), PREIMAGE, 'the user preimage must never be deleted');
  assert.deepEqual(backupsBeside(target), [], 'no backup may be orphaned');
  assert.equal(existsSync(first.record), false);
  assert.equal(existsSync(second.record), false);
});

test('batch restore returns the user preimage when the backup owner is processed first', () => {
  const { env } = fixture('kyrbis-batch-restore-owner-first-');
  const { first, second } = pair(env);
  const target = sharedTarget(first);
  seedPreimage(target);

  installAll([first], { env, noInitGlobal: true, force: true });
  installAll([second], { env, noInitGlobal: true, peers: [first] });

  restoreAll([first, second]);

  assert.equal(readFileSync(target, 'utf8'), PREIMAGE, 'the user preimage must never be deleted');
  assert.deepEqual(backupsBeside(target), [], 'no backup may be orphaned');
  assert.equal(existsSync(first.record), false);
  assert.equal(existsSync(second.record), false);
});

test('batch restore returns the user preimage when the non-backup peer is processed first', () => {
  const { env } = fixture('kyrbis-batch-restore-peer-first-');
  const { first, second } = pair(env);
  const target = sharedTarget(first);
  seedPreimage(target);

  installAll([first], { env, noInitGlobal: true, force: true });
  installAll([second], { env, noInitGlobal: true, peers: [first] });

  restoreAll([second, first]);

  assert.equal(readFileSync(target, 'utf8'), PREIMAGE, 'the user preimage must never be deleted');
  assert.deepEqual(backupsBeside(target), [], 'no backup may be orphaned');
  assert.equal(existsSync(first.record), false);
  assert.equal(existsSync(second.record), false);
});

test('batch uninstall without a preimage removes the shared target in either order', () => {
  for (const order of ['owner-first', 'peer-first'] as const) {
    const { env } = fixture(`kyrbis-batch-uninstall-empty-${order}-`);
    const { first, second } = pair(env);
    const target = sharedTarget(first);

    installAll([first, second], { env, noInitGlobal: true });
    uninstallAll(order === 'owner-first' ? [first, second] : [second, first]);

    assert.equal(existsSync(target), false, 'a file that never existed must not reappear');
    assert.deepEqual(backupsBeside(target), []);
    assert.equal(existsSync(first.record), false);
    assert.equal(existsSync(second.record), false);
  }
});

test('batch restore without a preimage removes the shared target in either order', () => {
  for (const order of ['owner-first', 'peer-first'] as const) {
    const { env } = fixture(`kyrbis-batch-restore-empty-${order}-`);
    const { first, second } = pair(env);
    const target = sharedTarget(first);

    installAll([first, second], { env, noInitGlobal: true });
    restoreAll(order === 'owner-first' ? [first, second] : [second, first]);

    assert.equal(existsSync(target), false, 'a file that never existed must not reappear');
    assert.deepEqual(backupsBeside(target), []);
    assert.equal(existsSync(first.record), false);
    assert.equal(existsSync(second.record), false);
  }
});

test('layered batch restore keeps the reactivated peer layer when the owner restores first', () => {
  const { env } = fixture('kyrbis-batch-layered-owner-first-');
  const { first, second } = pair(env);
  const target = sharedTarget(first);
  seedPreimage(target);

  // U → v1 (first backs up the preimage) + peer; a user edit, then v2 on first only.
  installAll([first], { env, noInitGlobal: true, force: true });
  installAll([second], { env, noInitGlobal: true, peers: [first] });
  writeFileSync(target, 'user edited rules\n');
  installAll([first], { env, noInitGlobal: true, force: true, peers: [second] });

  restoreAll([first, second]);

  assert.equal(
    readFileSync(target, 'utf8'),
    'user edited rules\n',
    'the intermediate layer is restored in place, never deleted by the batch peer',
  );
  assert.ok(readInstallRecord(first), 'the previous record is reactivated and still owns the file');
  assert.equal(existsSync(second.record), false);
  assert.ok(
    elementAt(readInstallRecord(first)?.outputs ?? [], 0).backup,
    'the reactivated bottom layer keeps the user preimage backup',
  );
});

test('layered batch restore keeps the reactivated peer layer when the peer restores first', () => {
  const { env } = fixture('kyrbis-batch-layered-peer-first-');
  const { first, second } = pair(env);
  const target = sharedTarget(first);
  seedPreimage(target);

  installAll([first], { env, noInitGlobal: true, force: true });
  installAll([second], { env, noInitGlobal: true, peers: [first] });
  writeFileSync(target, 'user edited rules\n');
  installAll([first], { env, noInitGlobal: true, force: true, peers: [second] });

  restoreAll([second, first]);

  assert.equal(readFileSync(target, 'utf8'), 'user edited rules\n');
  assert.ok(readInstallRecord(first), 'the previous record is reactivated and still owns the file');
  assert.equal(existsSync(second.record), false);
});

test('batch restore adopts the preimage into the reactivated peer layer in reverse order', () => {
  const { env } = fixture('kyrbis-batch-layered-adopt-');
  const { first, second } = pair(env);
  const target = sharedTarget(first);
  seedPreimage(target);

  // Only the peer upgrades: its v2 backs up the edit while first keeps the bottom preimage.
  installAll([first], { env, noInitGlobal: true, force: true });
  installAll([second], { env, noInitGlobal: true, peers: [first] });
  writeFileSync(target, 'user edited rules\n');
  installAll([second], { env, noInitGlobal: true, force: true, peers: [first] });

  restoreAll([second, first]);

  assert.equal(readFileSync(target, 'utf8'), 'user edited rules\n');
  assert.equal(existsSync(first.record), false);
  const reactivated = readInstallRecord(second);
  assert.ok(reactivated, 'the peer previous record is reactivated');
  assert.ok(
    elementAt(reactivated?.outputs ?? [], 0).backup,
    'the bottom-layer preimage must be adopted, not orphaned',
  );

  // The adopted preimage must still be recoverable by the final owner.
  restoreAll([second], { force: true });
  assert.equal(readFileSync(target, 'utf8'), PREIMAGE);
  assert.deepEqual(backupsBeside(target), []);
});

test('batch uninstall hands the preimage to an external peer and the last peer returns it', () => {
  const { env } = fixture('kyrbis-batch-external-peer-');
  const cline = createAdapter('cline', { env });
  const warp = createAdapter('warp', { env });
  const jazz = createAdapter('jazz', { env });
  const target = sharedTarget(cline);
  seedPreimage(target);

  installAll([cline, warp, jazz], { env, noInitGlobal: true, force: true });
  uninstallAll([cline, warp], { peers: [jazz] });

  assert.ok(existsSync(target), 'the external peer still owns the canonical file');
  assert.match(readFileSync(target, 'utf8'), /managed-by: kyrbis/);
  assert.equal(existsSync(cline.record), false);
  assert.equal(existsSync(warp.record), false);
  assert.ok(
    elementAt(readInstallRecord(jazz)?.outputs ?? [], 0).backup,
    'the preimage backup must be adopted by the remaining external peer',
  );

  uninstallAll([jazz]);
  assert.equal(readFileSync(target, 'utf8'), PREIMAGE);
  assert.deepEqual(backupsBeside(target), []);
});

test('batch restore hands the preimage to an external peer and the last peer returns it', () => {
  const { env } = fixture('kyrbis-batch-restore-external-');
  const cline = createAdapter('cline', { env });
  const warp = createAdapter('warp', { env });
  const jazz = createAdapter('jazz', { env });
  const target = sharedTarget(cline);
  seedPreimage(target);

  installAll([cline, warp, jazz], { env, noInitGlobal: true, force: true });
  restoreAll([cline, warp], { peers: [jazz] });

  assert.ok(existsSync(target), 'the external peer still owns the canonical file');
  assert.equal(existsSync(cline.record), false);
  assert.equal(existsSync(warp.record), false);
  assert.ok(elementAt(readInstallRecord(jazz)?.outputs ?? [], 0).backup);

  uninstallAll([jazz]);
  assert.equal(readFileSync(target, 'utf8'), PREIMAGE);
  assert.deepEqual(backupsBeside(target), []);
});

test('batch options.peers naming batch members again does not double-count ownership', () => {
  const { env } = fixture('kyrbis-batch-self-peers-');
  const { first, second } = pair(env);
  const target = sharedTarget(first);
  seedPreimage(target);

  installAll([first, second], { env, noInitGlobal: true, force: true });
  uninstallAll([first, second], { peers: [first, second] });

  assert.equal(readFileSync(target, 'utf8'), PREIMAGE);
  assert.deepEqual(backupsBeside(target), []);
  assert.equal(existsSync(first.record), false);
  assert.equal(existsSync(second.record), false);
});

test('a mid-batch failure rolls back the shared preimage transfer completely', () => {
  const { env } = fixture('kyrbis-batch-crash-rollback-');
  const { first, second } = pair(env);
  const target = sharedTarget(first);
  seedPreimage(target);

  installAll([first, second], { env, noInitGlobal: true, force: true });
  const backup = elementAt(readInstallRecord(first)?.outputs ?? [], 0).backup as string;
  const firstRecordBefore = readFileSync(first.record, 'utf8');
  const secondRecordBefore = readFileSync(second.record, 'utf8');
  const targetBefore = readFileSync(target, 'utf8');
  const backupBefore = readFileSync(backup, 'utf8');

  // Fail after the owner transferred its backup and the peer started restoring the preimage.
  removal.failOnce.add(second.record);
  assert.throws(() => uninstallAll([first, second]), /injected cleanup failure/);

  assert.equal(readFileSync(target, 'utf8'), targetBefore, 'the managed file must be back');
  assert.equal(readFileSync(backup, 'utf8'), backupBefore, 'the preimage backup must be back');
  assert.equal(readFileSync(first.record, 'utf8'), firstRecordBefore);
  assert.equal(
    readFileSync(second.record, 'utf8'),
    secondRecordBefore,
    'the adopted backup reference must be rolled back too',
  );
  assert.equal(elementAt(readInstallRecord(second)?.outputs ?? [], 0).backup, null);
});
