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
import { describeLifecycle } from '../../installation/lifecycle/lifecycle-plan.js';
import { readInstallRecord } from '../../installation/records/records.js';
import type {
  LifecycleChange,
  LifecycleCommand,
  LifecyclePlan,
} from '../../shared/lifecycle-types.js';
import type { Adapter, ExecuteContext } from '../../shared/types.js';
import { executeLifecycle } from '../lifecycle-command.js';

/**
 * Batch dry-run previews must promise exactly what restoreAll/uninstallAll execute:
 * shared canonical targets are owned across the whole batch, so only the last remaining
 * owner restores or removes them. The preview simulates record survival in batch order
 * using reads only — it must never create or modify a record, backup, or target.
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
    HARNESS_OWNER: 'lifecycle-command-test',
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

function installPairWithPreimage(env: NodeJS.ProcessEnv, root: string) {
  const { first, second } = pair(env);
  const target = sharedTarget(first);
  seedPreimage(target);
  installAll([first, second], { env, noInitGlobal: true, force: true });
  const preimageBackup = elementAt(readInstallRecord(first)?.outputs ?? [], 0).backup as string;
  assert.ok(preimageBackup, 'the first installer backs up the user preimage');
  assert.equal(elementAt(readInstallRecord(second)?.outputs ?? [], 0).backup, null);
  return { first, second, target, preimageBackup, root };
}

for (const command of ['uninstall', 'restore'] as const) {
  for (const order of ['owner-first', 'peer-first'] as const) {
    test(`${command} dry-run plan matches the executed per-adapter actions (${order})`, () => {
      const { root, env } = fixture(`kyrbis-preview-actions-${command}-${order}-`);
      const { first, second, target, preimageBackup } = installPairWithPreimage(env, root);
      const batch = order === 'owner-first' ? [first, second] : [second, first];

      const before = treeSnapshot(root);
      const plans = preview(command, batch, root, env);
      assert.deepEqual(treeSnapshot(root), before, 'dry-run must not create or modify any file');

      // The batch reads records live during the unwind, so executing one member at a time
      // in batch order with the remaining members as peers reproduces each batch step.
      const executed: Array<{ action: string; source?: string }> = [];
      for (const [index, adapter] of batch.entries()) {
        const contentBefore = readFileSync(target, 'utf8');
        const peers = batch.filter((_, other) => other !== index);
        const backup = elementAt(readInstallRecord(adapter)?.outputs ?? [], 0).backup;
        if (command === 'restore') restoreAll([adapter], { peers });
        else uninstallAll([adapter], { peers });
        const contentAfter = existsSync(target) ? readFileSync(target, 'utf8') : null;
        executed.push(
          contentAfter === null
            ? { action: 'remove' }
            : contentAfter === contentBefore
              ? { action: 'keep' }
              : { action: 'restore-backup', source: backup as string },
        );
      }

      assert.equal(plans.length, batch.length);
      for (const [index, plan] of plans.entries()) {
        assert.equal(plan.adapter, elementAt(batch, index).name);
        const change = targetChange(plan, target);
        assert.equal(
          change.action,
          elementAt(executed, index).action,
          `${command} ${order}: plan step ${index} must match the executed action`,
        );
        if (change.action === 'restore-backup') {
          assert.equal(change.source, preimageBackup, 'the user preimage backup is restored');
          assert.equal(change.source, elementAt(executed, index).source);
        }
      }
      assert.equal(readFileSync(target, 'utf8'), PREIMAGE, 'the user preimage must survive');
      assert.deepEqual(backupsBeside(target), [], 'no backup may be orphaned');
      assert.equal(existsSync(first.record), false);
      assert.equal(existsSync(second.record), false);
    });

    test(`${command} dry-run plan promises the real batch final state (${order})`, () => {
      const { root, env } = fixture(`kyrbis-preview-batch-${command}-${order}-`);
      const { first, second, target } = installPairWithPreimage(env, root);
      const batch = order === 'owner-first' ? [first, second] : [second, first];

      const plans = preview(command, batch, root, env);
      // Fold the plans in batch order into the promised final content of the shared target.
      let promised: string | null = readFileSync(target, 'utf8');
      for (const plan of plans) {
        const change = targetChange(plan, target);
        if (change.action === 'keep') continue;
        if (change.action === 'remove') promised = null;
        else {
          assert.equal(change.action, 'restore-backup');
          promised = readFileSync(change.source as string, 'utf8');
        }
      }

      if (command === 'restore') restoreAll(batch);
      else uninstallAll(batch);

      if (promised === null) assert.equal(existsSync(target), false);
      else assert.equal(readFileSync(target, 'utf8'), promised);
      assert.equal(readFileSync(target, 'utf8'), PREIMAGE, 'the user preimage must survive');
      assert.deepEqual(backupsBeside(target), [], 'no backup may be orphaned');
      const byName = new Map(batch.map((adapter) => [adapter.name, adapter]));
      for (const plan of plans) {
        const adapter = byName.get(plan.adapter);
        assert.ok(adapter);
        const recordChange = plan.changes.find((item) => item.path === adapter.record);
        assert.ok(recordChange);
        assert.equal(existsSync(adapter.record), recordChange.action !== 'remove');
      }
    });
  }
}

for (const order of ['owner-first', 'peer-first'] as const) {
  test(`layered batch restore dry-run restores the intermediate backup in place (${order})`, () => {
    const { root, env } = fixture(`kyrbis-preview-layered-${order}-`);
    const { first, second } = pair(env);
    const target = sharedTarget(first);
    seedPreimage(target);

    // U → v1 (first backs up the preimage) + peer; a user edit, then v2 on one adapter only.
    installAll([first], { env, noInitGlobal: true, force: true });
    installAll([second], { env, noInitGlobal: true, peers: [first] });
    writeFileSync(target, 'user edited rules\n');
    const upgraded = order === 'owner-first' ? first : second;
    const other = order === 'owner-first' ? second : first;
    installAll([upgraded], { env, noInitGlobal: true, force: true, peers: [other] });
    const batch = [upgraded, other];
    const intermediate = elementAt(readInstallRecord(upgraded)?.outputs ?? [], 0).backup as string;
    assert.ok(intermediate, 'the upgraded layer backs up the intermediate edit');

    const before = treeSnapshot(root);
    const plans = preview('restore', batch, root, env, { force: true });
    assert.deepEqual(treeSnapshot(root), before, 'dry-run must not create or modify any file');

    // The reactivating layer unwinds its own intermediate backup even though the peer owns
    // the target; the peer keeps the file because the reactivated layer still owns it.
    const upgradedChange = targetChange(elementAt(plans, 0), target);
    assert.equal(upgradedChange.action, 'restore-backup');
    assert.equal(upgradedChange.source, intermediate);
    assert.equal(targetChange(elementAt(plans, 1), target).action, 'keep');
    const recordChange = elementAt(plans, 0).changes.find((item) => item.path === upgraded.record);
    assert.equal(recordChange?.action, 'restore-backup');

    restoreAll(batch, { force: true });
    assert.equal(readFileSync(target, 'utf8'), 'user edited rules\n');
    assert.equal(existsSync(other.record), false);
    const reactivated = readInstallRecord(upgraded);
    assert.ok(reactivated, 'the previous record is reactivated and still owns the file');
    assert.ok(
      elementAt(reactivated?.outputs ?? [], 0).backup,
      'the user preimage backup stays with the reactivated layer',
    );
  });
}

test('a three-peer batch dry-run keeps the shared target until the final owner', () => {
  const { root, env } = fixture('kyrbis-preview-triple-');
  const cline = createAdapter('cline', { env });
  const warp = createAdapter('warp', { env });
  const jazz = createAdapter('jazz', { env });
  const target = sharedTarget(cline);
  seedPreimage(target);
  installAll([cline, warp, jazz], { env, noInitGlobal: true, force: true });
  const preimageBackup = elementAt(readInstallRecord(cline)?.outputs ?? [], 0).backup as string;
  assert.ok(preimageBackup);

  const before = treeSnapshot(root);
  const plans = preview('uninstall', [cline, warp, jazz], root, env);
  assert.deepEqual(treeSnapshot(root), before, 'dry-run must not create or modify any file');

  assert.deepEqual(
    plans.map((plan) => targetChange(plan, target).action),
    ['keep', 'keep', 'restore-backup'],
  );
  assert.equal(targetChange(elementAt(plans, 2), target).source, preimageBackup);

  uninstallAll([cline, warp, jazz]);
  assert.equal(readFileSync(target, 'utf8'), PREIMAGE);
  assert.deepEqual(backupsBeside(target), []);
});

test('a batch dry-run still hands the preimage to an external peer', () => {
  const { root, env } = fixture('kyrbis-preview-external-batch-');
  const cline = createAdapter('cline', { env });
  const warp = createAdapter('warp', { env });
  const jazz = createAdapter('jazz', { env });
  const target = sharedTarget(cline);
  seedPreimage(target);
  installAll([cline, warp, jazz], { env, noInitGlobal: true, force: true });

  const plans = preview('uninstall', [cline, warp], root, env, { external: [jazz] });
  assert.deepEqual(
    plans.map((plan) => targetChange(plan, target).action),
    ['keep', 'keep'],
  );

  uninstallAll([cline, warp], { peers: [jazz] });
  assert.ok(existsSync(target), 'the external peer still owns the canonical file');
  assert.ok(
    elementAt(readInstallRecord(jazz)?.outputs ?? [], 0).backup,
    'the external peer adopts the preimage backup',
  );
});

test('single-adapter dry-run plans are unchanged without batch peers', () => {
  const { root, env } = fixture('kyrbis-preview-single-');
  const codex = createAdapter('codex', { env });
  installAll([codex], { env, noInitGlobal: true });
  installAll([codex], { env, noInitGlobal: true });
  for (const command of ['restore', 'uninstall'] as const) {
    const plans = preview(command, [codex], root, env);
    assert.deepEqual(plans, [describeLifecycle(command, codex, false, [])]);
  }
});

test('a single shared adapter still defers to an external peer in dry-run', () => {
  const { root, env } = fixture('kyrbis-preview-external-');
  const devin = createAdapter('devin', { env });
  const windsurf = createAdapter('windsurf', { env });
  installAll([devin], { env, noInitGlobal: true });
  installAll([windsurf], { env, noInitGlobal: true, peers: [devin] });
  for (const command of ['restore', 'uninstall'] as const) {
    const plans = preview(command, [devin], root, env, { external: [windsurf] });
    assert.deepEqual(plans, [describeLifecycle(command, devin, false, [windsurf])]);
    assert.equal(targetChange(elementAt(plans, 0), sharedTarget(devin)).action, 'keep');
  }
});

test('a modified shared target blocks the batch dry-run without writing', () => {
  const { root, env } = fixture('kyrbis-preview-modified-');
  const { first, second, target } = installPairWithPreimage(env, root);
  writeFileSync(target, `${readFileSync(target, 'utf8')}\nuser edit\n`);
  const before = treeSnapshot(root);
  assert.throws(() => preview('uninstall', [first, second], root, env), /modified/);
  assert.deepEqual(treeSnapshot(root), before);
});

test('a missing preimage backup blocks the batch dry-run without writing', () => {
  const { root, env } = fixture('kyrbis-preview-missing-backup-');
  const { first, second, preimageBackup } = installPairWithPreimage(env, root);
  rmSync(preimageBackup);
  const before = treeSnapshot(root);
  assert.throws(() => preview('restore', [first, second], root, env), /backup files are missing/i);
  assert.deepEqual(treeSnapshot(root), before);
});

test('a missing record mid-batch fails the dry-run after the first plan without writing', () => {
  const { root, env } = fixture('kyrbis-preview-missing-record-');
  const { first, second } = installPairWithPreimage(env, root);
  rmSync(second.record);
  const before = treeSnapshot(root);
  assert.throws(
    () => preview('uninstall', [first, second], root, env),
    /No Kyrbis installation found/,
  );
  assert.deepEqual(treeSnapshot(root), before);
});

test('a missing record backup blocks the layered batch dry-run without writing', () => {
  const { root, env } = fixture('kyrbis-preview-missing-record-backup-');
  const { first, second } = pair(env);
  installAll([first], { env, noInitGlobal: true });
  installAll([second], { env, noInitGlobal: true, peers: [first] });
  installAll([first], { env, noInitGlobal: true, peers: [second] });
  const recordBackup = readInstallRecord(first)?.recordBackup as string;
  assert.ok(recordBackup);
  rmSync(recordBackup);
  const before = treeSnapshot(root);
  assert.throws(() => preview('restore', [first, second], root, env), /backup files are missing/i);
  assert.deepEqual(treeSnapshot(root), before);
});
