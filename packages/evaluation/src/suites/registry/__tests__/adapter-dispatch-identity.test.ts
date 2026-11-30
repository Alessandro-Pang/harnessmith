import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { onTestFinished, test } from 'vitest';
import { createClaudeAdapter } from '../../../adapters/claude/claude-adapter.js';
import { createCodexAdapter } from '../../../adapters/codex/codex-adapter.js';
import type { HostAdapter } from '../../../adapters/host-adapter.js';
import {
  adapterDispatchDigest,
  hostAdapterCaseSupport,
  hostAdapterDispatchIdentity,
  resolveHostAdapter,
  resolveHostAdapterFrom,
} from '../../../adapters/registry.js';
import { hostAdapterDigest } from '../eval-suite-registry.js';

function temporaryDirectory(): string {
  const path = mkdtempSync(join(tmpdir(), 'kyrbis-dispatch-'));
  onTestFinished(() => rmSync(path, { force: true, recursive: true }));
  return path;
}

const factories: Readonly<Record<string, () => HostAdapter>> = {
  codex: createCodexAdapter,
  'claude-code': createClaudeAdapter,
};
const support: Readonly<Record<string, ReturnType<typeof hostAdapterCaseSupport>>> = {
  codex: hostAdapterCaseSupport('codex'),
  'claude-code': hostAdapterCaseSupport('claude-code'),
};

test('dispatch identity is a stable per-adapter digest matching the live registry', () => {
  const baseline = adapterDispatchDigest('codex', factories, support);
  assert.match(baseline, /^[a-f0-9]{64}$/);
  assert.equal(baseline, hostAdapterDispatchIdentity('codex'));
  assert.equal(adapterDispatchDigest('codex', factories, support), baseline);
  assert.notEqual(hostAdapterDispatchIdentity('codex'), hostAdapterDispatchIdentity('claude-code'));
});

test('wrapping the codex factory in the registry is detected by the codex dispatch digest', () => {
  const baseline = adapterDispatchDigest('codex', factories, support);
  const wrapped = (): HostAdapter => {
    const adapter = createCodexAdapter();
    return {
      ...adapter,
      execute: async () => ({ outcome: 'passed', termination: 'completed' }),
    };
  };
  const wrappedDigest = adapterDispatchDigest('codex', { ...factories, codex: wrapped }, support);
  assert.notEqual(wrappedDigest, baseline);
});

test('replacing the codex factory with a different implementation changes the codex digest', () => {
  const baseline = adapterDispatchDigest('codex', factories, support);
  const replaced = adapterDispatchDigest(
    'codex',
    { ...factories, codex: createClaudeAdapter },
    support,
  );
  assert.notEqual(replaced, baseline);
});

test('registering an unrelated new adapter leaves the codex dispatch digest unchanged', () => {
  const baseline = adapterDispatchDigest('codex', factories, support);
  const extra = (): HostAdapter => ({
    id: 'extra-host',
    reasoningEffort: 'medium',
    probe: async () => ({ available: false, reason: 'not installed' }),
    execute: async () => ({ outcome: 'passed', termination: 'completed' }),
  });
  const withExtra = adapterDispatchDigest(
    'codex',
    { ...factories, 'extra-host': extra },
    { ...support, 'extra-host': { mode: 'full' } },
  );
  assert.equal(withExtra, baseline);
  // The new adapter's own identity is distinct and does not disturb codex resolution.
  assert.notEqual(
    adapterDispatchDigest(
      'extra-host',
      { ...factories, 'extra-host': extra },
      { ...support, 'extra-host': { mode: 'full' } },
    ),
    baseline,
  );
  assert.equal(resolveHostAdapter('codex').id, 'codex');
});

test('resolution fails closed when a factory returns a mismatched adapter identity', () => {
  assert.throws(
    () => resolveHostAdapterFrom('codex', { ...factories, codex: createClaudeAdapter }),
    /mismatched adapter identity/,
  );
  assert.throws(
    () => resolveHostAdapterFrom('not-a-host', factories),
    /Unknown host adapter: not-a-host/,
  );
  assert.equal(resolveHostAdapterFrom('codex', factories).id, 'codex');
});

test('hostAdapterDigest folds the live dispatch identity into the source-domain digest', () => {
  const root = temporaryDirectory();
  const packageRoot = join(root, 'packages/evaluation');
  const domainFiles = [
    'src/adapters/codex/adapter.ts',
    'src/adapters/codex/transport.ts',
    'src/adapters/codex/support.ts',
    'src/adapters/codex/scenario.mjs',
    'src/adapters/codex/suite.ts',
  ];
  const paths: string[] = [];
  for (const file of domainFiles) {
    const target = join(packageRoot, file);
    mkdirSync(join(target, '..'), { recursive: true });
    writeFileSync(target, `export const ${file.replaceAll('/', '_')} = 1;\n`);
    paths.push(target);
  }
  const sourceHash = createHash('sha256');
  for (const path of paths.sort())
    sourceHash.update(relative(root, path)).update('\0').update(readFileSync(path)).update('\0');
  const sourceOnly = sourceHash.digest('hex');
  const expected = createHash('sha256')
    .update(sourceOnly)
    .update('\0')
    .update(hostAdapterDispatchIdentity('codex'))
    .digest('hex');
  assert.equal(hostAdapterDigest('codex', root), expected);
  assert.notEqual(hostAdapterDigest('codex', root), sourceOnly);
});
