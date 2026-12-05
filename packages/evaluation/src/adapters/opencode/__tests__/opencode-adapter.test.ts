import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import { temporaryDirectory } from '../../../__tests__/run-fixture.js';
import {
  evaluationContractDigest,
  evaluationRegistry,
  hostAdapterDigest,
} from '../../../suites/registry/eval-suite-registry.js';
import {
  HOST_ADAPTER_SOURCE_DOMAINS,
  hostAdapterSourceDomains,
} from '../../host-adapter-domains.js';
import {
  adapterDispatchDigest,
  hostAdapterCaseSupport,
  hostAdapterDispatchIdentity,
  registeredHostAdapters,
  resolveHostAdapter,
} from '../../registry.js';
import { createOpenCodeAdapter } from '../opencode-adapter.js';
import { probeOpenCodeCli } from '../opencode-probe.js';
import { isOpenCodeSupportedCase } from '../opencode-support.js';
import { completedCapture, OPENCODE_SESSION, opencodeJsonl } from './opencode-test-helpers.js';

test('registry resolves the full OpenCode adapter across every registry family', () => {
  assert.ok(registeredHostAdapters().includes('opencode'));
  const adapter = resolveHostAdapter('opencode');
  assert.equal(adapter.id, 'opencode');
  assert.equal(adapter.reasoningEffort, 'medium');
  assert.equal(hostAdapterCaseSupport('opencode').mode, 'full');
  const entries = evaluationRegistry();
  assert.ok(entries.length > 0);
  // Forced-compaction instrumentation is unavailable on the OpenCode run
  // contract; that one behavior case stays explicitly unsupported while every
  // other registry case is bound.
  const unsupported = entries.filter((entry) => !isOpenCodeSupportedCase(entry));
  assert.deepEqual(
    unsupported.map((entry) => entry.id),
    ['behavior:memory-autopilot-unprompted'],
  );
  assert.ok(entries.filter(isOpenCodeSupportedCase).length > 0);
  for (const family of ['behavior', 'memory', 'reasoning']) {
    assert.ok(entries.some((entry) => entry.family === family && isOpenCodeSupportedCase(entry)));
  }
});

test('full-mode case support surfaces the per-case predicate and binds it into the dispatch identity', () => {
  const support = hostAdapterCaseSupport('opencode');
  assert.equal(support.mode, 'full');
  if (!('supports' in support) || typeof support.supports !== 'function') {
    assert.fail('full-mode OpenCode support must surface the declared per-case predicate');
  }
  for (const entry of evaluationRegistry()) {
    assert.equal(support.supports(entry), isOpenCodeSupportedCase(entry), entry.id);
  }
  const factories = { opencode: createOpenCodeAdapter };
  const live = adapterDispatchDigest('opencode', factories, { opencode: support });
  assert.equal(live, hostAdapterDispatchIdentity('opencode'));
  const plainFull = adapterDispatchDigest('opencode', factories, { opencode: { mode: 'full' } });
  assert.notEqual(
    live,
    plainFull,
    'the declared per-case predicate must be bound into the dispatch identity',
  );
});

test('unsupported cases stay evaluator-inconclusive without any host call', async () => {
  let hostCalls = 0;
  const adapter = createOpenCodeAdapter({
    probe: async () => ({ available: true, version: 'mock 2.3.2' }),
    runProcess: async () => {
      hostCalls += 1;
      return completedCapture(opencodeJsonl({ sessionId: OPENCODE_SESSION }));
    },
  });
  assert.deepEqual(await adapter.probe(), { available: true, version: 'mock 2.3.2' });
  const existing = evaluationRegistry().find(
    (entry) => entry.id === 'behavior:memory-autopilot-unprompted',
  );
  assert.ok(existing);
  const blocked = { ...existing, family: 'future-family' } as never;
  const result = await adapter.execute(
    blocked,
    {
      scenarioId: existing.id,
      attempt: 1,
      maxAttempts: 2,
      deadlineMs: Date.now() + 1000,
      signal: new AbortController().signal,
    },
    {
      packageArtifact: '/tmp/unused.tgz',
      expectedPackageSha256: 'a'.repeat(64),
      model: 'm',
      concurrency: 1,
      scenarioBudgetMs: 1000,
      matrixBudgetMs: 1000,
      maxOutputBytes: 1024,
      outputDir: '/tmp/unused-evidence',
      hostVersion: 'mock',
    },
  );
  assert.deepEqual(result, {
    outcome: 'evaluator-inconclusive',
    termination: 'semantic-review-required',
  });
  assert.equal(hostCalls, 0);
});

test('probe only runs version and run --help and fails closed on missing flags', async () => {
  const calls: string[][] = [];
  const locate = async () => '/usr/local/bin/opencode';
  const runCommand = async (_executable: string, args: string[]) => {
    calls.push(args);
    if (args[0] === '--version') return { exitCode: 0, stdout: '2.3.2\n', stderr: '' };
    return {
      exitCode: 0,
      stdout: 'run --standalone --format --model --session --archived',
      stderr: '',
    };
  };
  const probed = await probeOpenCodeCli(runCommand, locate);
  assert.deepEqual(calls, [['--version'], ['run', '--help']]);
  assert.deepEqual(probed, { available: true, version: '2.3.2' });
  assert.deepEqual(await probeOpenCodeCli(runCommand, async () => null), {
    available: false,
    reason: 'OpenCode CLI is unavailable',
  });
  const missingFlags = await probeOpenCodeCli(
    async (_executable, args) =>
      args[0] === '--version'
        ? { exitCode: 0, stdout: '0.0.1', stderr: '' }
        : { exitCode: 0, stdout: 'run --format --model', stderr: '' },
    locate,
  );
  assert.equal(missingFlags.available, false);
  if (!missingFlags.available) assert.match(missingFlags.reason, /--archived/);
  const failedVersion = await probeOpenCodeCli(
    async () => ({ exitCode: 1, stdout: '', stderr: 'boom' }),
    locate,
  );
  assert.equal(failedVersion.available, false);
});

test('adapter digest domains isolate OpenCode changes from other hosts and the shared contract', () => {
  const root = temporaryDirectory();
  const packageRoot = join(root, 'packages/evaluation');
  const files: Record<string, string> = {
    'src/suites/shared.ts': 'export const shared = 1;\n',
    'src/adapters/registry.ts': 'export const registry = 1;\n',
    'src/adapters/codex/adapter.ts': 'export const codexAdapter = 1;\n',
    'src/adapters/claude/adapter.ts': 'export const claudeAdapter = 1;\n',
    'src/adapters/opencode/adapter.ts': 'export const opencodeAdapter = 1;\n',
    'src/adapters/opencode/scenario.mjs': 'export const scenario = 1;\n',
    'catalog/data.json': '{"version":1}\n',
  };
  for (const [path, content] of Object.entries(files)) {
    const target = join(packageRoot, path);
    mkdirSync(join(target, '..'), { recursive: true });
    writeFileSync(target, content);
  }
  const shared = evaluationContractDigest(root);
  const codex = hostAdapterDigest('codex', root);
  const claude = hostAdapterDigest('claude-code', root);
  const opencode = hostAdapterDigest('opencode', root);
  assert.notEqual(opencode, codex);
  assert.notEqual(opencode, claude);
  const append = (path: string) =>
    writeFileSync(join(packageRoot, path), '// drift\n', { flag: 'a' });
  append('src/adapters/opencode/adapter.ts');
  assert.equal(evaluationContractDigest(root), shared, 'OpenCode must not invalidate shared');
  assert.equal(hostAdapterDigest('codex', root), codex, 'OpenCode must not invalidate Codex');
  assert.equal(
    hostAdapterDigest('claude-code', root),
    claude,
    'OpenCode must not invalidate Claude',
  );
  assert.notEqual(hostAdapterDigest('opencode', root), opencode);
  const opencodeAfter = hostAdapterDigest('opencode', root);
  append('src/adapters/opencode/scenario.mjs');
  assert.notEqual(hostAdapterDigest('opencode', root), opencodeAfter);
  const opencodeFinal = hostAdapterDigest('opencode', root);
  append('src/adapters/codex/adapter.ts');
  assert.equal(
    hostAdapterDigest('opencode', root),
    opencodeFinal,
    'Codex must not invalidate OpenCode',
  );
  assert.equal(evaluationContractDigest(root), shared);
});

test('real worktree digests cover the OpenCode domain and stay distinct', () => {
  assert.deepEqual(hostAdapterSourceDomains('opencode'), ['src/adapters/opencode']);
  assert.ok(HOST_ADAPTER_SOURCE_DOMAINS.opencode);
  assert.ok(!hostAdapterSourceDomains('opencode').some((domain) => domain.includes('claude')));
  const shared = evaluationContractDigest();
  const codex = hostAdapterDigest('codex');
  const claude = hostAdapterDigest('claude-code');
  const opencode = hostAdapterDigest('opencode');
  assert.match(opencode, /^[a-f0-9]{64}$/);
  assert.notEqual(shared, opencode);
  assert.notEqual(codex, opencode);
  assert.notEqual(claude, opencode);
  assert.equal(hostAdapterDigest('opencode'), opencode);
});
