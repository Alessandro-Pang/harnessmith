import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import { temporaryDirectory } from '../../../__tests__/run-fixture.js';
import { writeCandidateTarball } from '../../../__tests__/tarball-fixture.js';
import type { HostAdapter } from '../../../adapters/host-adapter.js';
import { registeredHostAdapters, resolveHostAdapter } from '../../../adapters/registry.js';
import { verifySuiteEvidence } from '../../../contracts/eval-suite-gate.js';
import { evaluationFingerprint, repositoryRoot } from '../../../records/eval-fingerprint.js';
import { executeHostSuite } from '../../cli/eval-host-suite.js';
import {
  evaluationContractDigest,
  evaluationRegistry,
  hostAdapterDigest,
} from '../../registry/eval-suite-registry.js';

function writeSyntheticTree(root: string): string {
  const packageRoot = join(root, 'packages/evaluation');
  const files: Record<string, string> = {
    'src/suites/shared.ts': 'export const shared = 1;\n',
    'src/adapters/host-adapter.ts': 'export type Contract = unknown;\n',
    'src/adapters/registry.ts': 'export const registry = 1;\n',
    'src/adapters/codex/adapter.ts': 'export const codexAdapter = 1;\n',
    'src/adapters/codex/transport.ts': 'export const transport = 1;\n',
    'src/adapters/codex/support.ts': 'export const support = 1;\n',
    'src/adapters/codex/scenario.mjs': 'export const scenario = 1;\n',
    'src/adapters/codex/suite.ts': 'export const suite = 1;\n',
    'src/reasoning/r.ts': 'export const reasoning = 1;\n',
    'catalog/data.json': '{"version":1}\n',
    'src/__tests__/ignored.test.ts': 'export const ignored = 1;\n',
  };
  for (const [path, content] of Object.entries(files)) {
    const target = join(packageRoot, path);
    mkdirSync(join(target, '..'), { recursive: true });
    writeFileSync(target, content);
  }
  return packageRoot;
}

function authorizedCandidate(): { packageArtifact: string; expectedPackageSha256: string } {
  const directory = temporaryDirectory();
  const packageArtifact = join(directory, 'candidate.tgz');
  writeCandidateTarball(packageArtifact, repositoryRoot);
  return {
    packageArtifact,
    expectedPackageSha256: evaluationFingerprint(packageArtifact).packageArtifactSha256,
  };
}

function suiteOptions(overrides: Partial<Parameters<typeof executeHostSuite>[1]> = {}) {
  const directory = temporaryDirectory();
  return {
    ...authorizedCandidate(),
    model: 'gpt-5.6-sol',
    concurrency: 3,
    scenarioBudgetMs: 900_000,
    matrixBudgetMs: 3_600_000,
    maxOutputBytes: 1_048_576,
    outputDir: join(directory, 'evidence'),
    ...overrides,
  };
}

test('HostAdapter registry resolves Codex and rejects unknown hosts before execution', () => {
  assert.deepEqual(registeredHostAdapters(), ['codex', 'claude-code', 'opencode']);
  assert.equal(resolveHostAdapter('claude-code').id, 'claude-code');
  assert.equal(resolveHostAdapter('opencode').id, 'opencode');
  const adapter = resolveHostAdapter('codex');
  assert.equal(adapter.id, 'codex');
  assert.equal(adapter.reasoningEffort, 'medium');
  assert.equal(typeof adapter.probe, 'function');
  assert.equal(typeof adapter.execute, 'function');
  assert.throws(() => resolveHostAdapter('not-a-host'), /Unknown host adapter: not-a-host/);
});

test('adapter domain digest isolates host execution code from the shared contract', () => {
  const root = temporaryDirectory();
  const packageRoot = writeSyntheticTree(root);
  const shared = evaluationContractDigest(root);
  const codex = hostAdapterDigest('codex', root);
  assert.match(shared, /^[a-f0-9]{64}$/);
  assert.match(codex, /^[a-f0-9]{64}$/);
  assert.notEqual(shared, codex);

  const append = (path: string) =>
    writeFileSync(join(packageRoot, path), '// drift\n', { flag: 'a' });

  for (const adapterFile of [
    'src/adapters/codex/adapter.ts',
    'src/adapters/codex/transport.ts',
    'src/adapters/codex/support.ts',
    'src/adapters/codex/scenario.mjs',
    'src/adapters/codex/suite.ts',
  ]) {
    append(adapterFile);
    assert.equal(
      evaluationContractDigest(root),
      shared,
      `${adapterFile} must not invalidate shared`,
    );
    assert.notEqual(
      hostAdapterDigest('codex', root),
      codex,
      `${adapterFile} must invalidate codex`,
    );
  }

  append('src/suites/shared.ts');
  assert.notEqual(evaluationContractDigest(root), shared);
  const sharedAfterSuiteChange = evaluationContractDigest(root);
  append('src/reasoning/r.ts');
  assert.notEqual(evaluationContractDigest(root), sharedAfterSuiteChange);
  const sharedAfterReasoningChange = evaluationContractDigest(root);
  append('src/__tests__/ignored.test.ts');
  assert.equal(evaluationContractDigest(root), sharedAfterReasoningChange);
  append('src/adapters/registry.ts');
  assert.equal(
    evaluationContractDigest(root),
    sharedAfterReasoningChange,
    'dispatch-only adapter registration must not invalidate the shared scoring contract',
  );
  assert.throws(() => hostAdapterDigest('unknown', root), /Unknown host adapter source domain/);
  assert.throws(
    () => hostAdapterDigest('codex', temporaryDirectory()),
    /Host adapter source domain is missing/,
  );
});

test('real worktree digests are distinct, stable, and cover the split domains', () => {
  const shared = evaluationContractDigest();
  const codex = hostAdapterDigest('codex');
  assert.match(shared, /^[a-f0-9]{64}$/);
  assert.match(codex, /^[a-f0-9]{64}$/);
  assert.notEqual(shared, codex);
  assert.equal(evaluationContractDigest(), shared);
  assert.equal(hostAdapterDigest('codex'), codex);
});

test('a mock adapter claiming passed cannot bypass independent Evidence Rebind', async () => {
  const lifecycle: string[] = [];
  const forged = {
    outcome: 'passed',
    termination: 'completed',
    recordRef: 'forged:record',
    recordSha256: 'f'.repeat(64),
    evidenceKinds: ['forged-evidence'],
  };
  const adapter: HostAdapter = {
    id: 'codex',
    reasoningEffort: 'medium',
    probe: async () => ({ available: true, version: 'mock-cli 1.0.0' }),
    prepare: () => {
      lifecycle.push('prepare');
    },
    execute: async () => forged as unknown as Awaited<ReturnType<HostAdapter['execute']>>,
    dispose: () => {
      lifecycle.push('dispose');
    },
  };
  const options = suiteOptions();
  const summary = await executeHostSuite(adapter, options);

  assert.deepEqual(lifecycle, ['prepare', 'dispose']);
  assert.equal(summary.schemaVersion, 3);
  assert.equal(summary.recordType, 'host-evaluation-suite');
  assert.equal(summary.host.adapter, 'codex');
  assert.equal(summary.host.version, 'mock-cli 1.0.0');
  assert.equal(summary.host.reasoningEffort, 'medium');
  assert.equal(summary.candidateSha256, options.expectedPackageSha256);
  assert.equal(summary.contractSha256, evaluationContractDigest());
  assert.equal(summary.adapterSha256, hostAdapterDigest('codex'));
  assert.notEqual(summary.result, 'passed');
  const entries = evaluationRegistry();
  assert.equal(summary.results.length, entries.length);
  for (const result of summary.results) {
    // Without persisted evidence the independent rebind fails closed, and the
    // forged adapter fields never enter the suite record.
    assert.equal(result.outcome, 'evaluator-failed');
    assert.equal(result.termination, 'evaluator-failure');
    assert.ok(result.evidenceError);
    assert.equal(result.recordRef, undefined);
    assert.equal(result.recordSha256, undefined);
    assert.equal(result.evidenceKinds, undefined);
  }
  assert.equal(existsSync(join(options.outputDir, 'suite-summary.json')), true);
});

test('an unavailable host probe fails closed before creating evidence', async () => {
  const adapter: HostAdapter = {
    id: 'codex',
    reasoningEffort: 'medium',
    probe: async () => ({ available: false, reason: 'mock CLI missing' }),
    execute: async () => ({ outcome: 'passed', termination: 'completed' }),
  };
  const options = suiteOptions();
  await assert.rejects(
    executeHostSuite(adapter, options),
    /Host adapter codex is unavailable: mock CLI missing/,
  );
  assert.equal(existsSync(options.outputDir), false);
});

test('adapter exceptions and transport faults keep evaluator/infra classification and the circuit', async () => {
  const crashing: HostAdapter = {
    id: 'codex',
    reasoningEffort: 'medium',
    probe: async () => ({ available: true, version: 'mock-cli 1.0.0' }),
    execute: async () => {
      throw new Error('adapter crashed');
    },
  };
  const crashed = await executeHostSuite(crashing, suiteOptions());
  assert.notEqual(crashed.result, 'passed');
  assert.ok(crashed.results.every((result) => result.outcome === 'evaluator-failed'));

  const unavailable: HostAdapter = {
    id: 'codex',
    reasoningEffort: 'medium',
    probe: async () => ({ available: true, version: 'mock-cli 1.0.0' }),
    execute: async () => ({ outcome: 'infra-inconclusive', termination: 'transport-failure' }),
  };
  const blocked = await executeHostSuite(unavailable, suiteOptions());
  assert.equal(blocked.circuitOpen, true);
  assert.notEqual(blocked.result, 'passed');
  assert.ok(blocked.results.some((result) => result.outcome === 'infra-blocked'));
  assert.ok(blocked.results.every((result) => result.outcome.startsWith('infra-')));
});

test('suite gate rejects legacy, drifted, and identity-incomplete summaries fail closed', () => {
  const candidateSha256 = 'a'.repeat(64);
  const now = new Date().toISOString();
  const base = {
    schemaVersion: 3,
    recordType: 'host-evaluation-suite',
    candidateSha256,
    contractSha256: evaluationContractDigest(),
    adapterSha256: hostAdapterDigest('codex'),
    host: {
      adapter: 'codex',
      version: 'codex-cli 1.2.3',
      model: 'gpt-5.6-sol',
      reasoningEffort: 'medium',
    },
    startedAt: now,
    finishedAt: now,
    results: [],
  };
  const verify = (summary: unknown) => {
    const directory = temporaryDirectory();
    writeFileSync(join(directory, 'suite-summary.json'), `${JSON.stringify(summary)}\n`);
    return verifySuiteEvidence({ directory, candidateSha256, maxAgeDays: 7 });
  };

  assert.throws(
    () => verify({ ...base, schemaVersion: 2, recordType: 'codex-evaluation-suite' }),
    /complete unified evaluation suite record is required/,
  );
  assert.throws(
    () => verify({ ...base, recordType: 'codex-evaluation-suite' }),
    /complete unified evaluation suite record is required/,
  );
  assert.throws(
    () => verify({ ...base, candidateSha256: 'b'.repeat(64) }),
    /Suite candidate or evaluator contract has changed/,
  );
  assert.throws(
    () => verify({ ...base, contractSha256: '0'.repeat(64) }),
    /Suite candidate or evaluator contract has changed/,
  );
  assert.throws(
    () => verify({ ...base, host: { ...base.host, adapter: 'opencode' } }),
    /Suite Host\/model\/effort identity is incomplete/,
  );
  assert.throws(
    () => verify({ ...base, host: { ...base.host, reasoningEffort: 'high' } }),
    /Suite Host\/model\/effort identity is incomplete/,
  );
  assert.throws(
    () => verify({ ...base, host: { ...base.host, version: '' } }),
    /Suite Host\/model\/effort identity is incomplete/,
  );
  assert.throws(
    () => verify({ ...base, adapterSha256: '0'.repeat(64) }),
    /Suite candidate or evaluator contract has changed/,
  );
  assert.throws(
    () => verify({ ...base, startedAt: 'not-a-date' }),
    /Suite timestamps are invalid or stale/,
  );
  assert.throws(() => verify(base), /Unified suite contains missing or non-passing cases/);
});
