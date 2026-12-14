/**
 * Coverage driver for claude-fixture and claude-fixture-init. prepare/dispose
 * run against a real local candidate tarball; initializeClaudeFixture is
 * exercised with a stubbed `checked` so no git, installer, or Harness CLI
 * subprocess actually runs. Auth isolation modes use controlled ambient env.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeCandidateTarball } from '../../../__tests__/tarball-fixture.js';
import type { HostEvalAttempt } from '../../../planning/eval-runner.js';
import { evaluationFingerprint, repositoryRoot } from '../../../records/eval-fingerprint.js';
import type { EvaluationCase } from '../../../suites/registry/eval-suite-registry.js';
import type { HostAdapterContext } from '../../host-adapter.js';
import {
  type ClaudeFixture,
  disposeClaudeFixture,
  prepareClaudeFixture,
  seedClaudeFixture,
} from '../claude-fixture.js';
import { initializeClaudeFixture } from '../claude-fixture-init.js';

const work = mkdtempSync(join(tmpdir(), 'kyrbis-claude-fixture-cov-'));
const packageArtifact = join(work, 'candidate.tgz');
writeCandidateTarball(packageArtifact, repositoryRoot);
const expectedPackageSha256 = evaluationFingerprint(packageArtifact).packageArtifactSha256;

const entry = (sourceId: string, promptVariant = 0): EvaluationCase => ({
  id: `memory:${sourceId}:${promptVariant}`,
  family: 'memory',
  sourceId,
  promptVariant,
  implemented: true,
  requirements: [],
});
const attempt: HostEvalAttempt = {
  scenarioId: 'memory:one-shot-request:0',
  attempt: 1,
  maxAttempts: 2,
  deadlineMs: Date.now() + 60_000,
  signal: new AbortController().signal,
};
const context = (outputDir: string): HostAdapterContext => ({
  packageArtifact,
  expectedPackageSha256,
  model: 'claude-sonnet-4-6',
  concurrency: 1,
  scenarioBudgetMs: 900_000,
  matrixBudgetMs: 3_600_000,
  maxOutputBytes: 1_048_576,
  outputDir,
  hostVersion: '2.1.74',
});

const prepared: ClaudeFixture[] = [];
const prepare = (sourceId: string, promptVariant = 0) => {
  const outputDir = join(work, `evidence-${sourceId}-${promptVariant}-${prepared.length}`);
  const fixture = prepareClaudeFixture({
    entry: entry(sourceId, promptVariant),
    context: context(outputDir),
    attempt,
    outputDir,
  });
  prepared.push(fixture);
  return fixture;
};

try {
  // --- prepare: scope mapping, version, paths ------------------------------
  const globalFixture = prepare('one-shot-request');
  assert.equal(globalFixture.scope, 'global');
  assert.equal(globalFixture.variant, 0);
  assert.equal(globalFixture.scenario.id, 'one-shot-request');
  assert.equal(globalFixture.packageArtifactSha256, expectedPackageSha256);
  assert.ok(globalFixture.packageVersion.length > 0);
  assert.ok(globalFixture.runId.startsWith('claude-memory-one-shot-request-0-'));
  assert.ok(existsSync(join(globalFixture.packageRoot, 'package.json')));
  assert.equal(globalFixture.recordDir, join(work, `evidence-one-shot-request-0-0`));
  const projectFixture = prepare('project-constraint');
  assert.equal(projectFixture.scope, 'project');
  const crossSession = prepare('cross-session-recall');
  assert.equal(crossSession.scope, 'global');

  // --- prepare: variant out of range ---------------------------------------
  assert.throws(
    () =>
      prepareClaudeFixture({
        entry: entry('one-shot-request', 9),
        context: context(join(work, 'bad')),
        attempt,
        outputDir: join(work, 'bad'),
      }),
    /unknown memory scenario or prompt variant/u,
  );

  // --- seedClaudeFixture requires an initialized environment ---------------
  assert.throws(() => seedClaudeFixture(globalFixture), /environment is not initialized/u);

  // --- initializeClaudeFixture: missing dependencies -----------------------
  const noDeps = join(work, 'no-deps');
  mkdirSync(noDeps);
  assert.throws(
    () => initializeClaudeFixture(globalFixture, noDeps, {}),
    /Repository dependencies are unavailable/u,
  );

  // --- initializeClaudeFixture with stubbed checked (no git/installer) -----
  const stubInit = (ambient: NodeJS.ProcessEnv) => {
    const fixture = prepare('one-shot-request');
    const calls: Array<{ command: string; args: string[] }> = [];
    fixture.checked = (command, args) => {
      calls.push({ command, args });
      mkdirSync(join(fixture.repo, '.agent-docs'), { recursive: true });
      return { status: 0, stdout: '{}', stderr: '', error: null };
    };
    initializeClaudeFixture(fixture, repositoryRoot, ambient);
    return { fixture, calls };
  };

  const apiKey = stubInit({
    ANTHROPIC_API_KEY: 'sk-ant-test',
    PATH: '/usr/bin',
    CLAUDE_EVAL_PROVIDER_ENV: 'ANTHROPIC_API_KEY',
  });
  assert.equal(apiKey.fixture.authMode, 'api-key');
  assert.equal(apiKey.fixture.env?.ANTHROPIC_API_KEY, 'sk-ant-test');
  assert.equal(apiKey.calls.length, 4);
  assert.deepEqual(apiKey.calls[0]?.args, ['init', '-b', 'main']);
  assert.ok(apiKey.calls[1]?.args.includes('install'));
  assert.ok(apiKey.calls[2]?.args.includes('global'));
  assert.ok(apiKey.calls[3]?.args.includes('project'));
  assert.ok(existsSync(join(apiKey.fixture.shimDir, 'krx')));
  assert.ok(existsSync(join(apiKey.fixture.shimDir, 'kyrbis')));
  assert.ok(existsSync(join(apiKey.fixture.repo, 'package.json')));
  assert.ok(existsSync(join(apiKey.fixture.packageRoot, 'node_modules')));

  const configDir = join(work, 'claude-config-source');
  mkdirSync(configDir);
  writeFileSync(join(configDir, '.credentials.json'), '{"token":"x"}');
  const credentials = stubInit({ CLAUDE_CONFIG_DIR: configDir, PATH: '/usr/bin' });
  assert.equal(credentials.fixture.authMode, 'credentials-file');
  assert.ok(existsSync(join(credentials.fixture.configDir, '.credentials.json')));
  assert.equal(credentials.fixture.env?.ANTHROPIC_API_KEY, undefined);

  const ambient = stubInit({ PATH: '/usr/bin' });
  assert.equal(ambient.fixture.authMode, 'ambient');

  // --- dispose --------------------------------------------------------------
  const disposable = prepare('status-readonly');
  const disposableRoot = disposable.root;
  assert.ok(existsSync(disposableRoot));
  disposeClaudeFixture(disposable);
  assert.equal(existsSync(disposableRoot), false);
} finally {
  for (const fixture of prepared) {
    if (existsSync(fixture.root)) rmSync(fixture.root, { recursive: true, force: true });
  }
  rmSync(work, { recursive: true, force: true });
}

process.stdout.write('OK claude-fixture-coverage\n');
