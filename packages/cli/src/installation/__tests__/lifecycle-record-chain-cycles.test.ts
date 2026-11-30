import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { onTestFinished, test } from 'vitest';
import { elementAt } from '../../../../krx/src/__tests__/helpers/harness.js';
import { createAdapter } from '../../adapters/adapters.js';
import { KyrbisError } from '../../shared/errors.js';
import type { Adapter, InstallRecord } from '../../shared/types.js';
import { installAll } from '../install/install.js';
import { restoreAll, uninstallAll } from '../lifecycle/lifecycle.js';
import { recordChainPaths } from '../lifecycle/lifecycle-plan.js';
import { readInstallRecord, readInstallRecordAt } from '../records/records.js';

/**
 * recordBackup chain integrity. The snapshot walk (recordChainPaths) and the strict transfer
 * descent must share one cycle guard on absolute normalized paths: a two-node cycle or a
 * self-loop fails closed with INTEGRITY_ERROR before any write, while a legitimate deep chain
 * is walked in order and the shared preimage parks on its bottom layer. Both backup layers of
 * a cycle are contract-valid `.backup-` siblings, so only the cycle guard can stop the walk.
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
    HARNESS_OWNER: 'record-chain-cycles-test',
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

/** Every regular file under the fixture, so any rejected operation's writes are visible. */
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

/** Write one `.backup-` layer beside the record: a copy of `base` pointing at `recordBackup`. */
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

function assertCycleError(run: () => unknown): void {
  assert.throws(run, (error: unknown) => {
    assert.ok(error instanceof KyrbisError, `expected a KyrbisError, got: ${error}`);
    assert.equal(error.code, 'INTEGRITY_ERROR');
    assert.match(error.message, /cycle/i);
    return true;
  });
}

test('recordChainPaths walks a legitimate deep chain in order', () => {
  const { env } = fixture('kyrbis-chain-deep-paths-');
  const adapter = createAdapter('antigravity', { env });
  installAll([adapter], { env, noInitGlobal: true });
  const chain = deepChain(adapter, 10);

  assert.deepEqual(recordChainPaths(adapter, currentOf(adapter)), chain);
});

test('batch restore parks the preimage on the bottom of a legitimate deep peer chain', () => {
  const { env } = fixture('kyrbis-chain-deep-transfer-');
  const { first, second } = pair(env);
  const target = sharedTarget(first);
  seedPreimage(target);
  installAll([first], { env, noInitGlobal: true, force: true });
  installAll([second], { env, noInitGlobal: true, peers: [first] });
  const preimageBackup = elementAt(currentOf(first).outputs, 0).backup as string;
  assert.ok(preimageBackup);
  const chain = deepChain(second, 10);
  const bottom = elementAt(chain, chain.length - 1);

  restoreAll([first, second]);
  assert.match(readFileSync(target, 'utf8'), /managed-by: kyrbis/);
  const parked = readInstallRecordAt(second, bottom);
  assert.equal(
    elementAt(parked?.outputs ?? [], 0).backup,
    preimageBackup,
    'the strict descent parks the preimage on the bottom of the deep chain',
  );

  for (let index = 0; index < 10; index += 1) restoreAll([second]);
  assert.equal(readFileSync(target, 'utf8'), PREIMAGE);
  assert.equal(readInstallRecord(second), null);
});

test('recordChainPaths rejects a two-node recordBackup cycle with INTEGRITY_ERROR', () => {
  const { env } = fixture('kyrbis-chain-two-node-unit-');
  const adapter = createAdapter('antigravity', { env });
  installAll([adapter], { env, noInitGlobal: true });
  twoNodeCycle(adapter);

  assertCycleError(() => recordChainPaths(adapter, currentOf(adapter)));
});

test('recordChainPaths rejects a self-loop recordBackup with INTEGRITY_ERROR', () => {
  const { env } = fixture('kyrbis-chain-self-loop-unit-');
  const adapter = createAdapter('antigravity', { env });
  installAll([adapter], { env, noInitGlobal: true });
  selfLoop(adapter);

  assertCycleError(() => recordChainPaths(adapter, currentOf(adapter)));
});

test('restore rejects a cyclic own chain before writing anything', () => {
  const { root, env } = fixture('kyrbis-chain-cycle-restore-');
  const adapter = createAdapter('antigravity', { env });
  const target = sharedTarget(adapter);
  seedPreimage(target);
  installAll([adapter], { env, noInitGlobal: true, force: true });
  twoNodeCycle(adapter);
  const before = treeSnapshot(root);

  assertCycleError(() => restoreAll([adapter]));
  assert.deepEqual(treeSnapshot(root), before, 'a rejected cycle must not write anything');
});

test('uninstall rejects a self-loop own chain before writing anything', () => {
  const { root, env } = fixture('kyrbis-chain-self-loop-uninstall-');
  const adapter = createAdapter('antigravity', { env });
  const target = sharedTarget(adapter);
  seedPreimage(target);
  installAll([adapter], { env, noInitGlobal: true, force: true });
  selfLoop(adapter);
  const before = treeSnapshot(root);

  assertCycleError(() => uninstallAll([adapter]));
  assert.deepEqual(treeSnapshot(root), before, 'a rejected cycle must not write anything');
});

test('batch restore rejects a cyclic peer chain before writing anything', () => {
  const { root, env } = fixture('kyrbis-chain-cycle-batch-peer-');
  const { first, second } = pair(env);
  const target = sharedTarget(first);
  seedPreimage(target);
  installAll([first], { env, noInitGlobal: true, force: true });
  installAll([second], { env, noInitGlobal: true, peers: [first] });
  twoNodeCycle(second);
  const before = treeSnapshot(root);

  assertCycleError(() => restoreAll([first, second]));
  assert.deepEqual(treeSnapshot(root), before, 'a rejected cycle must not write anything');
});

test('restore rejects a cyclic external peer chain before writing anything', () => {
  const { root, env } = fixture('kyrbis-chain-cycle-external-peer-');
  const { first, second } = pair(env);
  const target = sharedTarget(first);
  seedPreimage(target);
  installAll([first], { env, noInitGlobal: true, force: true });
  installAll([second], { env, noInitGlobal: true, peers: [first] });
  selfLoop(second);
  const before = treeSnapshot(root);

  assertCycleError(() => restoreAll([first], { peers: [second] }));
  assert.deepEqual(treeSnapshot(root), before, 'a rejected cycle must not write anything');
});
