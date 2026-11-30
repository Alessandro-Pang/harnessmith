import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { onTestFinished, test } from 'vitest';
import { createAdapter } from '../../adapters/adapters.js';
import { KyrbisError } from '../../shared/errors.js';
import { codexHookPaths, installCodexHooks, restoreCodexHooks } from '../codex-hooks.js';

/**
 * Crash-between recovery: the install transaction writes backup → target →
 * record. A crash after the target write leaves managed bytes without a record;
 * re-install must verify record/command/backup and perform a controlled repair
 * (or conflict), never claim `unchanged` over an unmanaged installation.
 */

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-codex-crash-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const env = { ...process.env, HOME: root, CODEX_HOME: join(root, 'codex') };
  const scope = createAdapter('codex', { env });
  const runtimeEntry = join(root, 'package', 'bin', 'krx.mjs');
  return { root, scope, runtimeEntry };
}

const userHooks = {
  description: 'User-owned hooks',
  hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo user-stop', timeout: 30 }] }] },
};

test('a crash between target and record writes is repaired, not claimed unchanged', () => {
  const { scope, runtimeEntry } = fixture();
  const paths = codexHookPaths(scope.home);
  mkdirSync(scope.home, { recursive: true });
  const before = `${JSON.stringify(userHooks, null, 2)}\n`;
  writeFileSync(paths.target, before);
  installCodexHooks(scope, { runtimeEntry });
  const installedBytes = readFileSync(paths.target, 'utf8');
  const backupBytes = readFileSync(paths.backup, 'utf8');

  // Simulate the crash: the record write never happened.
  rmSync(paths.record);
  const repaired = installCodexHooks(scope, { runtimeEntry });
  assert.notEqual(repaired.action, 'unchanged');
  assert.equal(repaired.reasonCode, 'hooks-record-recovered');
  assert.ok(existsSync(paths.record));
  assert.equal(readFileSync(paths.target, 'utf8'), installedBytes);
  assert.equal(readFileSync(paths.backup, 'utf8'), backupBytes);
  const record = JSON.parse(readFileSync(paths.record, 'utf8'));
  assert.equal(record.backup.existed, true);
  assert.equal(record.contentDigest, repaired.afterDigest);

  // The repaired installation is fully restorable.
  restoreCodexHooks(scope, { runtimeEntry });
  assert.equal(readFileSync(paths.target, 'utf8'), before);
});

test('a clean-install crash without a prior file repairs to a restorable absence', () => {
  const { scope, runtimeEntry } = fixture();
  const paths = codexHookPaths(scope.home);
  installCodexHooks(scope, { runtimeEntry });
  rmSync(paths.record);
  assert.equal(existsSync(paths.backup), false);

  const repaired = installCodexHooks(scope, { runtimeEntry });
  assert.equal(repaired.reasonCode, 'hooks-record-recovered');
  const record = JSON.parse(readFileSync(paths.record, 'utf8'));
  assert.equal(record.backup.existed, false);
  restoreCodexHooks(scope, { runtimeEntry });
  assert.equal(existsSync(paths.target), false);
});

test('managed bytes with a conflicting record command fail closed', () => {
  const { scope, runtimeEntry } = fixture();
  const paths = codexHookPaths(scope.home);
  installCodexHooks(scope, { runtimeEntry });
  const record = JSON.parse(readFileSync(paths.record, 'utf8'));
  record.hookCommand = '"node" "/other/krx.mjs" host signal . --stdin --json';
  writeFileSync(paths.record, `${JSON.stringify(record, null, 2)}\n`);
  const targetBytes = readFileSync(paths.target, 'utf8');

  assert.throws(() => installCodexHooks(scope, { runtimeEntry }), /record/);
  assert.equal(readFileSync(paths.target, 'utf8'), targetBytes);
});

test('a recorded backup that disappeared blocks the unchanged claim', () => {
  const { scope, runtimeEntry } = fixture();
  const paths = codexHookPaths(scope.home);
  mkdirSync(scope.home, { recursive: true });
  writeFileSync(paths.target, `${JSON.stringify(userHooks, null, 2)}\n`);
  installCodexHooks(scope, { runtimeEntry });
  rmSync(paths.backup);

  assert.throws(() => installCodexHooks(scope, { runtimeEntry }), /backup/);
  assert.ok(existsSync(paths.record));
});

test('dry-run previews the record recovery without writing', () => {
  const { scope, runtimeEntry } = fixture();
  const paths = codexHookPaths(scope.home);
  installCodexHooks(scope, { runtimeEntry });
  rmSync(paths.record);
  const plan = installCodexHooks(scope, { runtimeEntry, dryRun: true });
  assert.equal(plan.dryRun, true);
  assert.equal(plan.action, 'install');
  assert.equal(existsSync(paths.record), false);
});

test('a crash followed by a different runtime conflicts instead of overwriting the backup', () => {
  const { root, scope, runtimeEntry } = fixture();
  const paths = codexHookPaths(scope.home);
  mkdirSync(scope.home, { recursive: true });
  const before = `${JSON.stringify(userHooks, null, 2)}\n`;
  writeFileSync(paths.target, before);
  installCodexHooks(scope, { runtimeEntry });
  const installedBytes = readFileSync(paths.target, 'utf8');
  const backupBytes = readFileSync(paths.backup, 'utf8');
  rmSync(paths.record); // crash between the target and record writes

  const otherEntry = join(root, 'package', 'bin', 'krx-other.mjs');
  const expectConflict = (error: unknown): boolean => {
    assert.ok(error instanceof KyrbisError);
    assert.equal(error.code, 'STATE_CONFLICT');
    assert.equal(error.reason, 'hooks-crash-state-conflict');
    return true;
  };
  assert.throws(() => installCodexHooks(scope, { runtimeEntry: otherEntry }), expectConflict);
  assert.equal(readFileSync(paths.target, 'utf8'), installedBytes);
  assert.equal(readFileSync(paths.backup, 'utf8'), backupBytes);
  assert.equal(existsSync(paths.record), false);
  // The dry-run preview reports the same conflict without writing anything.
  assert.throws(
    () => installCodexHooks(scope, { runtimeEntry: otherEntry, dryRun: true }),
    expectConflict,
  );
  assert.equal(readFileSync(paths.backup, 'utf8'), backupBytes);

  // Re-running with the originally installed runtime recovers the record, and
  // restore returns the exact pre-install bytes.
  const repaired = installCodexHooks(scope, { runtimeEntry });
  assert.equal(repaired.reasonCode, 'hooks-record-recovered');
  assert.equal(readFileSync(paths.backup, 'utf8'), backupBytes);
  restoreCodexHooks(scope, { runtimeEntry });
  assert.equal(readFileSync(paths.target, 'utf8'), before);
  assert.equal(existsSync(paths.backup), false);
});

test('an existing user backup without managed targets is never overwritten', () => {
  const { scope, runtimeEntry } = fixture();
  const paths = codexHookPaths(scope.home);
  mkdirSync(scope.home, { recursive: true });
  const targetBytes = `${JSON.stringify(userHooks, null, 2)}\n`;
  writeFileSync(paths.target, targetBytes);
  const userBackup = '{"hooks":{},"description":"user-owned backup"}\n';
  mkdirSync(dirname(paths.backup), { recursive: true });
  writeFileSync(paths.backup, userBackup);

  assert.throws(() => installCodexHooks(scope, { runtimeEntry }), /backup/);
  assert.equal(readFileSync(paths.backup, 'utf8'), userBackup);
  assert.equal(readFileSync(paths.target, 'utf8'), targetBytes);
  assert.equal(existsSync(paths.record), false);
});

test('an orphan backup without a target is preserved, not deleted', () => {
  const { scope, runtimeEntry } = fixture();
  const paths = codexHookPaths(scope.home);
  mkdirSync(dirname(paths.backup), { recursive: true });
  const userBackup = '{"hooks":{},"description":"user-owned backup"}\n';
  writeFileSync(paths.backup, userBackup);

  assert.throws(() => installCodexHooks(scope, { runtimeEntry }), /backup/);
  assert.equal(readFileSync(paths.backup, 'utf8'), userBackup);
  assert.equal(existsSync(paths.target), false);
  assert.equal(existsSync(paths.record), false);
});

test('a crash before the target write completes the install without touching the backup', () => {
  const { scope, runtimeEntry } = fixture();
  const paths = codexHookPaths(scope.home);
  mkdirSync(scope.home, { recursive: true });
  const before = `${JSON.stringify(userHooks, null, 2)}\n`;
  writeFileSync(paths.target, before);
  mkdirSync(dirname(paths.backup), { recursive: true });
  // Crash after the backup write but before the target write: the backup is
  // byte-identical to the still-unmanaged target, proving the pre-install state.
  writeFileSync(paths.backup, before);

  const preview = installCodexHooks(scope, { runtimeEntry, dryRun: true });
  assert.equal(preview.action, 'install');
  assert.equal(preview.reasonCode, 'hooks-crash-recovery-ready');
  assert.equal(readFileSync(paths.target, 'utf8'), before);
  assert.equal(existsSync(paths.record), false);

  const installed = installCodexHooks(scope, { runtimeEntry });
  assert.equal(installed.reasonCode, 'hooks-crash-recovered');
  assert.equal(readFileSync(paths.backup, 'utf8'), before);
  const record = JSON.parse(readFileSync(paths.record, 'utf8'));
  assert.equal(record.backup.existed, true);
  assert.equal(record.contentDigest, installed.afterDigest);

  restoreCodexHooks(scope, { runtimeEntry });
  assert.equal(readFileSync(paths.target, 'utf8'), before);
  assert.equal(existsSync(paths.backup), false);
});
