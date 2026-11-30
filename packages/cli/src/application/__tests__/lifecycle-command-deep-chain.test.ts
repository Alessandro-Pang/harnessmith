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
import { readInstallRecord, readInstallRecordAt } from '../../installation/records/records.js';
import { KyrbisError } from '../../shared/errors.js';
import type {
  LifecycleChange,
  LifecycleCommand,
  LifecyclePlan,
} from '../../shared/lifecycle-types.js';
import type { Adapter, ExecuteContext, InstallRecord } from '../../shared/types.js';
import { executeLifecycle } from '../lifecycle-command.js';

/**
 * Dry-run parity for the shared-preimage hand-off target chain. The live transfer descends the
 * surviving peer's whole recordBackup chain strictly, so the preview must read-resolve the same
 * chain under the same hand-off conditions: a damaged second layer or a cyclic chain rejects
 * both dry-run and execute with zero writes, while uninstall (which adopts into the current
 * layer) and legitimate deep chains keep preview == execute.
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
    HARNESS_OWNER: 'lifecycle-command-deep-chain-test',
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

const PREIMAGE = 'original personal rules\n';

function seedPreimage(target: string): void {
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, PREIMAGE);
}

/** Every regular file under the fixture, so any preview or rejected-execute write is visible. */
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

function currentOf(adapter: Adapter): InstallRecord {
  const record = readInstallRecord(adapter);
  assert.ok(record, `expected an installed record for ${adapter.name}`);
  return record;
}

function writeLayer(
  adapter: Adapter,
  base: InstallRecord,
  suffix: string,
  recordBackup: string | null,
): string {
  const path = `${adapter.record}.backup-${suffix}`;
  writeFileSync(path, `${JSON.stringify({ ...base, recordBackup }, null, 2)}\n`);
  return path;
}

function pointCurrentAt(adapter: Adapter, recordBackup: string): void {
  const current = currentOf(adapter);
  writeFileSync(adapter.record, `${JSON.stringify({ ...current, recordBackup }, null, 2)}\n`);
}

/** current -> b <-> c: a two-node cycle between two contract-valid backup layers. */
function twoNodeCycle(adapter: Adapter): void {
  const base = currentOf(adapter);
  const b = `${adapter.record}.backup-cycle-b`;
  const c = `${adapter.record}.backup-cycle-c`;
  writeLayer(adapter, base, 'cycle-c', b);
  writeLayer(adapter, base, 'cycle-b', c);
  pointCurrentAt(adapter, b);
}

/** current -> b -> b: a self-loop on a contract-valid backup layer. */
function selfLoop(adapter: Adapter): void {
  const base = currentOf(adapter);
  const b = `${adapter.record}.backup-self-loop`;
  writeLayer(adapter, base, 'self-loop', b);
  pointCurrentAt(adapter, b);
}

/** current -> deep-1 -> ... -> deep-<layers>: a legitimate acyclic chain; returns every path. */
function deepChain(adapter: Adapter, layers: number): string[] {
  const base = currentOf(adapter);
  let next: string | null = null;
  const paths: string[] = [];
  for (let index = layers; index >= 1; index -= 1) {
    const path = writeLayer(adapter, base, `deep-${index}`, next);
    paths.unshift(path);
    next = path;
  }
  assert.ok(next);
  pointCurrentAt(adapter, next);
  return [adapter.record, ...paths];
}

function previewContext(env: NodeJS.ProcessEnv) {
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
  return { logs, context };
}

function previewOptions(root: string, force = false) {
  return { agent: [], project: root, dryRun: true, json: true, force };
}

function preview(
  command: LifecycleCommand,
  batch: Adapter[],
  root: string,
  env: NodeJS.ProcessEnv,
  external: Adapter[] = [],
): LifecyclePlan[] {
  const { logs, context } = previewContext(env);
  const code = executeLifecycle(
    command,
    batch,
    previewOptions(root),
    context,
    false,
    () => external,
  );
  assert.equal(code, 0);
  return logs.map((line) => JSON.parse(line) as LifecyclePlan);
}

function assertIntegrityError(run: () => unknown, pattern: RegExp): void {
  assert.throws(run, (error: unknown) => {
    assert.ok(error instanceof KyrbisError, `expected a KyrbisError, got: ${error}`);
    assert.equal(error.code, 'INTEGRITY_ERROR');
    assert.match(error.message, pattern);
    return true;
  });
}

function targetChange(plan: LifecyclePlan, target: string): LifecycleChange {
  const change = plan.changes.find((item) => item.path === target);
  assert.ok(change, `the ${plan.adapter} plan must mention the shared target ${target}`);
  return change;
}

/**
 * Three peer installs leave current -> direct -> secondLayer. The direct layer stays valid;
 * only the second layer down is damaged, which the transfer's strict descent must reject.
 */
function damagedSecondLayer(env: NodeJS.ProcessEnv) {
  const { first, second } = pair(env);
  const target = sharedTarget(first);
  seedPreimage(target);
  installAll([first], { env, noInitGlobal: true, force: true });
  installAll([second], { env, noInitGlobal: true, peers: [first] });
  installAll([second], { env, noInitGlobal: true, peers: [first] });
  installAll([second], { env, noInitGlobal: true, peers: [first] });
  const preimageBackup = elementAt(currentOf(first).outputs, 0).backup as string;
  assert.ok(preimageBackup);
  const direct = currentOf(second).recordBackup as string;
  assert.ok(direct);
  const directRecord = JSON.parse(readFileSync(direct, 'utf8')) as InstallRecord;
  const secondLayer = directRecord.recordBackup as string;
  assert.ok(secondLayer, 'the chain must be two recordBackups deep');
  writeFileSync(secondLayer, '{ damaged json');
  return { first, second, target, preimageBackup, secondLayer };
}

test('restore dry-run rejects a damaged second recordBackup layer exactly like execute', () => {
  const { root, env } = fixture('kyrbis-preview-damaged-second-layer-');
  const { first, second, secondLayer } = damagedSecondLayer(env);
  const before = treeSnapshot(root);

  const { context } = previewContext(env);
  assertIntegrityError(
    () =>
      executeLifecycle('restore', [first, second], previewOptions(root), context, false, () => []),
    /Invalid installation record/i,
  );
  assert.deepEqual(treeSnapshot(root), before, 'dry-run must not create or modify any file');

  assertIntegrityError(() => restoreAll([first, second]), /Invalid installation record/i);
  assert.deepEqual(treeSnapshot(root), before, 'the execute rejection must not write anything');
  assert.equal(readFileSync(secondLayer, 'utf8'), '{ damaged json');
});

test('uninstall dry-run and execute still match when a deeper layer is damaged', () => {
  const { root, env } = fixture('kyrbis-preview-uninstall-damaged-deep-');
  const { first, second, target, preimageBackup } = damagedSecondLayer(env);

  const before = treeSnapshot(root);
  const plans = preview('uninstall', [first, second], root, env);
  assert.deepEqual(treeSnapshot(root), before, 'dry-run must not create or modify any file');
  assert.equal(targetChange(elementAt(plans, 0), target).action, 'keep');
  const last = targetChange(elementAt(plans, 1), target);
  assert.equal(last.action, 'restore-backup');
  assert.equal(last.source, preimageBackup);

  // Uninstall adopts into the current layer and never descends the chain, so the damaged
  // deeper layer must not turn a matching preview into a failed execute.
  uninstallAll([first, second]);
  assert.equal(readFileSync(target, 'utf8'), PREIMAGE);
  assert.equal(existsSync(first.record), false);
  assert.equal(existsSync(second.record), false);
});

test('restore dry-run rejects a cyclic peer chain with zero writes', () => {
  const { root, env } = fixture('kyrbis-preview-cycle-peer-');
  const { first, second } = pair(env);
  const target = sharedTarget(first);
  seedPreimage(target);
  installAll([first], { env, noInitGlobal: true, force: true });
  installAll([second], { env, noInitGlobal: true, peers: [first] });
  twoNodeCycle(second);
  const before = treeSnapshot(root);

  const { context } = previewContext(env);
  assertIntegrityError(
    () =>
      executeLifecycle('restore', [first, second], previewOptions(root), context, false, () => []),
    /cycle/i,
  );
  assert.deepEqual(treeSnapshot(root), before, 'dry-run must not create or modify any file');

  assertIntegrityError(() => restoreAll([first, second]), /cycle/i);
  assert.deepEqual(treeSnapshot(root), before, 'the execute rejection must not write anything');
});

test('dry-run rejects a cyclic own chain for restore and uninstall', () => {
  const { root, env } = fixture('kyrbis-preview-cycle-own-');
  const adapter = createAdapter('antigravity', { env });
  installAll([adapter], { env, noInitGlobal: true });
  selfLoop(adapter);
  const before = treeSnapshot(root);

  for (const command of ['restore', 'uninstall'] as const) {
    const { context } = previewContext(env);
    assertIntegrityError(
      () => executeLifecycle(command, [adapter], previewOptions(root), context, false, () => []),
      /cycle/i,
    );
  }
  assert.deepEqual(treeSnapshot(root), before, 'dry-run must not create or modify any file');
});

test('restore dry-run previews a legitimate deep peer chain exactly like execute', () => {
  const { root, env } = fixture('kyrbis-preview-deep-chain-');
  const { first, second } = pair(env);
  const target = sharedTarget(first);
  seedPreimage(target);
  installAll([first], { env, noInitGlobal: true, force: true });
  installAll([second], { env, noInitGlobal: true, peers: [first] });
  const preimageBackup = elementAt(currentOf(first).outputs, 0).backup as string;
  assert.ok(preimageBackup);
  const chain = deepChain(second, 10);
  const bottom = elementAt(chain, chain.length - 1);

  const before = treeSnapshot(root);
  const plans = preview('restore', [first, second], root, env);
  assert.deepEqual(treeSnapshot(root), before, 'dry-run must not create or modify any file');
  assert.equal(targetChange(elementAt(plans, 0), target).action, 'keep');
  assert.equal(targetChange(elementAt(plans, 1), target).action, 'keep');

  restoreAll([first, second]);
  assert.match(readFileSync(target, 'utf8'), /managed-by: kyrbis/);
  const parked = readInstallRecordAt(second, bottom);
  assert.equal(
    elementAt(parked?.outputs ?? [], 0).backup,
    preimageBackup,
    'execute parks the preimage on the bottom layer the preview promised to keep',
  );
});
