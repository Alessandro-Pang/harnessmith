import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { onTestFinished, test } from 'vitest';
import { elementAt } from '../../../krx/src/__tests__/helpers/harness.js';
import { createAdapter } from '../adapters/adapters.js';
import { installAll } from '../installation/install.js';
import { restoreAll, uninstallAll } from '../installation/lifecycle.js';
import { describeLifecycle } from '../installation/lifecycle-plan.js';
import { readInstallRecord } from '../installation/records.js';
import type { Adapter } from '../shared/types.js';
import { statusAll } from '../status/status-inspection.js';

function fixture(prefix: string) {
  const root = mkdtempSync(join(tmpdir(), prefix));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const env = {
    ...process.env,
    HOME: root,
    HARNESS_MEMORY_HOME: join(root, 'memory'),
    HARNESS_PERSONAL_HOME: join(root, 'personal'),
    HARNESS_REPOSITORY_ROOT: join(root, 'repositories'),
    HARNESS_OWNER: 'shared-target-test',
  };
  delete (env as NodeJS.ProcessEnv).HARNESS_HOME;
  delete (env as NodeJS.ProcessEnv).HARNESS_STATE_HOME;
  return { root, env };
}

function pair(
  env: NodeJS.ProcessEnv,
  left: 'antigravity' | 'devin' | 'cline',
  right: 'antigravity-cli' | 'windsurf' | 'warp',
) {
  return {
    first: createAdapter(left, { env }),
    second: createAdapter(right, { env }),
  };
}

function sharedTarget(adapter: Adapter): string {
  return elementAt(adapter.outputs, 0).path;
}

function backupsBeside(target: string): string[] {
  return readdirSync(dirname(target)).filter((name) => name.startsWith('AGENTS.md.backup-'));
}

test('a shared instruction target is written once and owned by every peer record', () => {
  const { env } = fixture('kyrbis-shared-write-once-');
  const { first, second } = pair(env, 'antigravity', 'antigravity-cli');
  const target = sharedTarget(first);

  installAll([first, second], { env, noInitGlobal: true });

  assert.equal(target, sharedTarget(second));
  assert.match(readFileSync(target, 'utf8'), /managed-by: kyrbis/);
  assert.deepEqual(backupsBeside(target), [], 'the canonical file must not be rewritten per peer');
  const firstRecord = readInstallRecord(first);
  const secondRecord = readInstallRecord(second);
  assert.equal(elementAt(firstRecord?.outputs ?? [], 0).path, target);
  assert.equal(elementAt(secondRecord?.outputs ?? [], 0).path, target);
  assert.equal(
    elementAt(firstRecord?.outputs ?? [], 0).checksum,
    elementAt(secondRecord?.outputs ?? [], 0).checksum,
  );
  assert.equal(elementAt(firstRecord?.outputs ?? [], 0).backup, null);
  assert.equal(elementAt(secondRecord?.outputs ?? [], 0).backup, null);
});

test('installing a second peer into an existing shared target neither rewrites nor backs it up', () => {
  const { env } = fixture('kyrbis-shared-second-install-');
  const { first, second } = pair(env, 'antigravity', 'antigravity-cli');
  const target = sharedTarget(first);

  installAll([first], { env, noInitGlobal: true });
  const content = readFileSync(target, 'utf8');
  const mtime = statSync(target).mtimeMs;

  installAll([second], { env, noInitGlobal: true, peers: [first] });

  assert.equal(readFileSync(target, 'utf8'), content);
  assert.equal(statSync(target).mtimeMs, mtime);
  assert.deepEqual(backupsBeside(target), []);
  assert.equal(elementAt(readInstallRecord(second)?.outputs ?? [], 0).backup, null);
  assert.equal(elementAt(statusAll([second]), 0).outputs[0]?.status, 'managed');
});

test('uninstalling one peer keeps the shared target for the remaining peer; the last peer removes it', () => {
  const { env } = fixture('kyrbis-shared-peer-retain-');
  const { first, second } = pair(env, 'antigravity', 'antigravity-cli');
  const target = sharedTarget(first);

  installAll([first, second], { env, noInitGlobal: true });
  uninstallAll([first], { peers: [second] });

  assert.ok(existsSync(target), 'the remaining peer still owns the canonical file');
  assert.equal(existsSync(first.record), false);
  assert.ok(existsSync(second.record));
  assert.equal(elementAt(statusAll([second]), 0).outputs[0]?.status, 'managed');

  uninstallAll([second]);
  assert.equal(existsSync(target), false);
  assert.equal(existsSync(second.record), false);
});

test('uninstalling every peer in one batch removes the shared target exactly once', () => {
  const { env } = fixture('kyrbis-shared-batch-uninstall-');
  const { first, second } = pair(env, 'devin', 'windsurf');
  const target = sharedTarget(first);

  installAll([first, second], { env, noInitGlobal: true });
  uninstallAll([first, second]);

  assert.equal(existsSync(target), false);
  assert.equal(existsSync(first.record), false);
  assert.equal(existsSync(second.record), false);
});

test('a three-peer group keeps the shared target until the final peer uninstalls', () => {
  const { env } = fixture('kyrbis-shared-triple-');
  const cline = createAdapter('cline', { env });
  const warp = createAdapter('warp', { env });
  const jazz = createAdapter('jazz', { env });
  const target = sharedTarget(cline);

  installAll([cline, warp, jazz], { env, noInitGlobal: true });

  uninstallAll([cline], { peers: [warp, jazz] });
  assert.ok(existsSync(target));
  uninstallAll([warp], { peers: [jazz] });
  assert.ok(existsSync(target));
  assert.equal(elementAt(statusAll([jazz]), 0).outputs[0]?.status, 'managed');
  uninstallAll([jazz]);
  assert.equal(existsSync(target), false);
});

test('restore keeps a shared target while a peer still owns it', () => {
  const { env } = fixture('kyrbis-shared-restore-');
  const { first, second } = pair(env, 'devin', 'windsurf');
  const target = sharedTarget(first);

  installAll([first], { env, noInitGlobal: true });
  installAll([second], { env, noInitGlobal: true, peers: [first] });

  // first has no recordBackup: without peer retention restore would remove the file.
  restoreAll([first], { peers: [second] });

  assert.ok(existsSync(target));
  assert.equal(existsSync(first.record), false);
  assert.ok(existsSync(second.record));
  assert.equal(elementAt(statusAll([second]), 0).outputs[0]?.status, 'managed');
});

test('lifecycle dry-run reports keep for peer-retained targets and remove for the last peer', () => {
  const { env } = fixture('kyrbis-shared-dry-run-');
  const { first, second } = pair(env, 'antigravity', 'antigravity-cli');
  const target = sharedTarget(first);

  installAll([first, second], { env, noInitGlobal: true });

  const retained = describeLifecycle('uninstall', first, false, [second]);
  assert.equal(elementAt(retained.changes, 0).action, 'keep');
  assert.equal(elementAt(retained.changes, 0).path, target);

  const last = describeLifecycle('uninstall', second, false, []);
  assert.equal(elementAt(last.changes, 0).action, 'remove');

  const before = readFileSync(target, 'utf8');
  assert.equal(readFileSync(target, 'utf8'), before, 'dry-run never writes');
});

test('an unmanaged shared target still requires --force for every peer', () => {
  const { env } = fixture('kyrbis-shared-conflict-');
  const { first, second } = pair(env, 'antigravity', 'antigravity-cli');
  const target = sharedTarget(first);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, 'unmanaged personal rules\n');

  assert.throws(() => installAll([first, second], { env, noInitGlobal: true }), /require --force/);
  assert.equal(readFileSync(target, 'utf8'), 'unmanaged personal rules\n');
  assert.equal(existsSync(first.record), false);
  assert.equal(existsSync(second.record), false);
});

test('a modified shared target blocks peer uninstall without --force', () => {
  const { env } = fixture('kyrbis-shared-modified-');
  const { first, second } = pair(env, 'antigravity', 'antigravity-cli');
  const target = sharedTarget(first);

  installAll([first, second], { env, noInitGlobal: true });
  writeFileSync(target, `${readFileSync(target, 'utf8')}\nuser edit\n`);

  assert.throws(() => uninstallAll([first], { peers: [second] }), /modified/);
  assert.ok(existsSync(first.record));
  assert.ok(existsSync(second.record));
  assert.match(readFileSync(target, 'utf8'), /user edit/);
});
