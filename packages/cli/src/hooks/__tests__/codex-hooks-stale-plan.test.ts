import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, test, vi } from 'vitest';
import { createAdapter } from '../../adapters/adapters.js';
import { sha256 } from '../codex-hook-document.js';
import {
  codexHookPaths,
  installCodexHooks,
  restoreCodexHooks,
  uninstallCodexHooks,
} from '../codex-hooks.js';

/**
 * Stale-plan safety: the plan is computed before the scope lock, so the locked
 * execution must re-read target/record/backup and either recompute from the
 * fresh bytes (install/uninstall merge) or conflict (restore), never write a
 * plan built from stale content. The mock injects a concurrent mutation right
 * before the locked operation runs.
 */

const hookRace = vi.hoisted(() => ({ mutate: null as (() => void) | null }));

vi.mock('../../installation/operation-lock.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../installation/operation-lock.js')>();
  return {
    ...actual,
    withScopeLocks: ((scopes, operation, options) => {
      hookRace.mutate?.();
      return actual.withScopeLocks(scopes, operation, options);
    }) as typeof actual.withScopeLocks,
  };
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-codex-stale-'));
  onTestFinished(() => {
    hookRace.mutate = null;
    rmSync(root, { recursive: true, force: true });
  });
  const env = { ...process.env, HOME: root, CODEX_HOME: join(root, 'codex') };
  const scope = createAdapter('codex', { env });
  const runtimeEntry = join(root, 'package', 'bin', 'krx.mjs');
  return { scope, runtimeEntry };
}

const userHooks = {
  description: 'User-owned hooks',
  hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo user-stop', timeout: 30 }] }] },
};

function concurrentHooks(description: string) {
  return {
    description,
    hooks: {
      ...userHooks.hooks,
      PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo concurrent' }] }],
    },
  };
}

test('install recomputes from the fresh target when it changed after the plan', () => {
  const { scope, runtimeEntry } = fixture();
  const paths = codexHookPaths(scope.home);
  mkdirSync(scope.home, { recursive: true });
  writeFileSync(paths.target, `${JSON.stringify(userHooks, null, 2)}\n`);
  const concurrent = `${JSON.stringify(concurrentHooks('concurrent edit'), null, 2)}\n`;
  hookRace.mutate = () => writeFileSync(paths.target, concurrent);

  const plan = installCodexHooks(scope, { runtimeEntry });
  const installed = JSON.parse(readFileSync(paths.target, 'utf8'));
  // The concurrent user edit survives; managed groups are merged into it.
  assert.equal(installed.description, 'concurrent edit');
  assert.ok(installed.hooks.PreToolUse);
  assert.ok(installed.hooks.PreCompact);
  assert.ok(installed.hooks.SessionEnd);
  // The backup is the fresh pre-install content, not the stale plan content.
  assert.equal(readFileSync(paths.backup, 'utf8'), concurrent);
  assert.equal(plan.beforeDigest, sha256(concurrent));
  assert.equal(plan.afterDigest, sha256(readFileSync(paths.target, 'utf8')));
});

test('restore conflicts when the target changed after the plan', () => {
  const { scope, runtimeEntry } = fixture();
  const paths = codexHookPaths(scope.home);
  mkdirSync(scope.home, { recursive: true });
  writeFileSync(paths.target, `${JSON.stringify(userHooks, null, 2)}\n`);
  installCodexHooks(scope, { runtimeEntry });
  const edited = `${JSON.stringify(concurrentHooks('edited after plan'), null, 2)}\n`;
  hookRace.mutate = () => writeFileSync(paths.target, edited);

  assert.throws(() => restoreCodexHooks(scope, { runtimeEntry }), /changed|conflict/i);
  assert.equal(readFileSync(paths.target, 'utf8'), edited);
  assert.ok(existsSync(paths.record));
  assert.ok(existsSync(paths.backup));
});

test('restore conflicts when the backup changed after the plan', () => {
  const { scope, runtimeEntry } = fixture();
  const paths = codexHookPaths(scope.home);
  mkdirSync(scope.home, { recursive: true });
  const before = `${JSON.stringify(userHooks, null, 2)}\n`;
  writeFileSync(paths.target, before);
  installCodexHooks(scope, { runtimeEntry });
  hookRace.mutate = () => writeFileSync(paths.backup, 'tampered backup');

  assert.throws(() => restoreCodexHooks(scope, { runtimeEntry }), /backup|conflict/i);
  assert.notEqual(readFileSync(paths.target, 'utf8'), 'tampered backup');
  assert.ok(existsSync(paths.record));
});

test('uninstall recomputes from the fresh target and preserves concurrent edits', () => {
  const { scope, runtimeEntry } = fixture();
  const paths = codexHookPaths(scope.home);
  mkdirSync(scope.home, { recursive: true });
  writeFileSync(paths.target, `${JSON.stringify(userHooks, null, 2)}\n`);
  installCodexHooks(scope, { runtimeEntry });
  const installed = JSON.parse(readFileSync(paths.target, 'utf8'));
  const concurrent = `${JSON.stringify(
    {
      ...concurrentHooks('concurrent uninstall edit'),
      hooks: {
        ...concurrentHooks('x').hooks,
        PreCompact: installed.hooks.PreCompact,
        SessionEnd: installed.hooks.SessionEnd,
      },
    },
    null,
    2,
  )}\n`;
  hookRace.mutate = () => writeFileSync(paths.target, concurrent);

  uninstallCodexHooks(scope, { runtimeEntry });
  const cleaned = JSON.parse(readFileSync(paths.target, 'utf8'));
  assert.equal(cleaned.description, 'concurrent uninstall edit');
  assert.ok(cleaned.hooks.PreToolUse);
  assert.equal(cleaned.hooks.PreCompact, undefined);
  assert.equal(cleaned.hooks.SessionEnd, undefined);
  assert.equal(existsSync(paths.record), false);
});

test('uninstall conflicts when the record changed after the plan', () => {
  const { scope, runtimeEntry } = fixture();
  const paths = codexHookPaths(scope.home);
  mkdirSync(scope.home, { recursive: true });
  writeFileSync(paths.target, `${JSON.stringify(userHooks, null, 2)}\n`);
  installCodexHooks(scope, { runtimeEntry });
  const targetBytes = readFileSync(paths.target, 'utf8');
  hookRace.mutate = () => rmSync(paths.record);

  assert.throws(() => uninstallCodexHooks(scope, { runtimeEntry }), /record|conflict/i);
  assert.equal(readFileSync(paths.target, 'utf8'), targetBytes);
});
