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
import { Readable, Writable } from 'node:stream';
import { onTestFinished, test } from 'vitest';
import { elementAt } from '../../../../krx/src/__tests__/helpers/harness.js';
import { createAdapter } from '../../adapters/adapters.js';
import { installAll } from '../../installation/install/install.js';
import { restoreAll, uninstallAll } from '../../installation/lifecycle/lifecycle.js';
import { readInstallRecord } from '../../installation/records/records.js';
import type {
  LifecycleChange,
  LifecycleCommand,
  LifecyclePlan,
} from '../../shared/lifecycle-types.js';
import type { Adapter, ExecuteContext } from '../../shared/types.js';
import { executeLifecycle } from '../lifecycle-command.js';

/**
 * Dry-run previews for the shared-preimage hand-off when the surviving peer has a recordBackup
 * chain. Restore reactivates the direct recordBackup and replaces the current record, so the
 * preview must keep the identical managed content in the batch and only promise the preimage
 * return on a later restore of the reactivated layer. Uninstall deletes the chain, so it adopts
 * into the current output. Previews are reads only and must match what the unwind executes.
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
    HARNESS_OWNER: 'lifecycle-command-recordbackup-test',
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

/** Every regular file under the fixture, so any preview write or creation is visible. */
function treeSnapshot(root: string): Map<string, string> {
  const files = new Map<string, string>();
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile()) files.set(path, readFileSync(path, 'utf8'));
      else files.set(path, `non-regular entry: ${entry.name}`);
    }
  };
  walk(root);
  return files;
}

function preview(
  command: LifecycleCommand,
  batch: Adapter[],
  root: string,
  env: NodeJS.ProcessEnv,
  { external = [], force = false }: { external?: Adapter[]; force?: boolean } = {},
): LifecyclePlan[] {
  const logs: string[] = [];
  const context: ExecuteContext = {
    env,
    io: { log: (message) => logs.push(String(message)) },
    input: new Readable({ read() {} }),
    output: new Writable({
      write(_chunk, _encoding, callback) {
        callback();
      },
    }),
  };
  const code = executeLifecycle(
    command,
    batch,
    { agent: [], project: root, dryRun: true, json: true, force },
    context,
    false,
    () => external,
  );
  assert.equal(code, 0);
  return logs.map((line) => JSON.parse(line) as LifecyclePlan);
}

function targetChange(plan: LifecyclePlan, target: string): LifecycleChange {
  const change = plan.changes.find((item) => item.path === target);
  assert.ok(change, `the ${plan.adapter} plan must mention the shared target ${target}`);
  return change;
}

/**
 * A repeated peer install keeps a recordBackup while its current output has no backup.
 * Restore reactivates that recordBackup, so the leaving owner's preimage must be parked on
 * the reactivated layer — the batch preview keeps the identical managed content, and only a
 * later restore of the reactivated layer returns the preimage.
 */
function repeatedPeer(env: NodeJS.ProcessEnv) {
  const { first, second } = pair(env);
  const target = sharedTarget(first);
  seedPreimage(target);
  installAll([first], { env, noInitGlobal: true, force: true });
  installAll([second], { env, noInitGlobal: true, peers: [first] });
  installAll([second], { env, noInitGlobal: true, peers: [first] });
  const preimageBackup = elementAt(readInstallRecord(first)?.outputs ?? [], 0).backup as string;
  assert.ok(preimageBackup);
  assert.equal(elementAt(readInstallRecord(second)?.outputs ?? [], 0).backup, null);
  assert.ok(readInstallRecord(second)?.recordBackup);
  return { first, second, target, preimageBackup };
}

for (const order of ['owner-first', 'peer-first'] as const) {
  test(`batch restore dry-run parks the preimage on the reactivated recordBackup layer (${order})`, () => {
    const { root, env } = fixture(`kyrbis-preview-recordbackup-${order}-`);
    const { first, second, target, preimageBackup } = repeatedPeer(env);
    const batch = order === 'owner-first' ? [first, second] : [second, first];

    const before = treeSnapshot(root);
    const plans = preview('restore', batch, root, env);
    assert.deepEqual(treeSnapshot(root), before, 'dry-run must not create or modify any file');

    // Both steps keep the identical managed content; the preimage is parked, not restored yet.
    assert.equal(targetChange(elementAt(plans, 0), target).action, 'keep');
    assert.equal(targetChange(elementAt(plans, 1), target).action, 'keep');

    restoreAll(batch);
    assert.match(readFileSync(target, 'utf8'), /managed-by: kyrbis/);
    assert.equal(existsSync(first.record), false);
    const reactivated = readInstallRecord(second);
    assert.ok(reactivated, 'the peer previous record is reactivated');
    assert.equal(
      elementAt(reactivated?.outputs ?? [], 0).backup,
      preimageBackup,
      'the preimage is parked on the reactivated layer',
    );

    // A later restore of the reactivated layer previews and performs the preimage return.
    const nextBefore = treeSnapshot(root);
    const nextPlans = preview('restore', [second], root, env);
    assert.deepEqual(treeSnapshot(root), nextBefore, 'dry-run must not create or modify any file');
    const last = targetChange(elementAt(nextPlans, 0), target);
    assert.equal(last.action, 'restore-backup');
    assert.equal(last.source, preimageBackup);

    restoreAll([second]);
    assert.equal(
      readFileSync(target, 'utf8'),
      PREIMAGE,
      'the final restore returns the user preimage',
    );
    assert.deepEqual(backupsBeside(target), [], 'no backup may be orphaned');
  });
}

test('batch restore dry-run keeps the intermediate backup and parks the preimage on the recordBackup layer', () => {
  const { root, env } = fixture('kyrbis-preview-intermediate-recordbackup-');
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
  assert.ok(intermediate);

  const before = treeSnapshot(root);
  const plans = preview('restore', [first, second], root, env, { force: true });
  assert.deepEqual(treeSnapshot(root), before, 'dry-run must not create or modify any file');
  assert.equal(targetChange(elementAt(plans, 0), target).action, 'keep');
  const secondChange = targetChange(elementAt(plans, 1), target);
  assert.equal(secondChange.action, 'restore-backup');
  assert.equal(
    secondChange.source,
    intermediate,
    'the current layer restores its own intermediate backup',
  );

  restoreAll([first, second], { force: true });
  assert.equal(readFileSync(target, 'utf8'), 'user edited rules\n');
  assert.equal(existsSync(first.record), false);
  const reactivated = readInstallRecord(second);
  assert.ok(reactivated);
  assert.equal(
    elementAt(reactivated?.outputs ?? [], 0).backup,
    preimageBackup,
    'the bottom preimage is parked even though the current layer had an intermediate backup',
  );

  const nextBefore = treeSnapshot(root);
  const nextPlans = preview('restore', [second], root, env, { force: true });
  assert.deepEqual(treeSnapshot(root), nextBefore);
  const last = targetChange(elementAt(nextPlans, 0), target);
  assert.equal(last.action, 'restore-backup');
  assert.equal(last.source, preimageBackup);

  restoreAll([second], { force: true });
  assert.equal(readFileSync(target, 'utf8'), PREIMAGE);
  assert.deepEqual(backupsBeside(target), []);
});

test('batch uninstall with a repeated peer still adopts the preimage into the current layer', () => {
  const { root, env } = fixture('kyrbis-preview-uninstall-recordbackup-');
  const { first, second, target, preimageBackup } = repeatedPeer(env);

  const before = treeSnapshot(root);
  const plans = preview('uninstall', [first, second], root, env);
  assert.deepEqual(treeSnapshot(root), before, 'dry-run must not create or modify any file');
  assert.equal(targetChange(elementAt(plans, 0), target).action, 'keep');
  const last = targetChange(elementAt(plans, 1), target);
  assert.equal(
    last.action,
    'restore-backup',
    'uninstall deletes the chain, so it adopts into the current output',
  );
  assert.equal(last.source, preimageBackup);

  uninstallAll([first, second]);
  assert.equal(readFileSync(target, 'utf8'), PREIMAGE);
  assert.deepEqual(backupsBeside(target), []);
  assert.equal(existsSync(first.record), false);
  assert.equal(existsSync(second.record), false);
});
