import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import { temporaryDirectory } from '../../../__tests__/run-fixture.js';
import { mockClaudeAdapter } from '../../../adapters/claude/__tests__/claude-suite-mock.js';
import {
  claudeAttempt,
  claudeCandidate,
  claudeContext,
  claudeEntry,
  claudeStreamJson,
  completedCapture,
  readOnlyAgent,
  sessionIdFromArgs,
  statusReportAgent,
} from '../../../adapters/claude/__tests__/claude-test-helpers.js';
import { createClaudeAdapter } from '../../../adapters/claude/claude-adapter.js';
import { CLAUDE_CORE_MEMORY_SCENARIOS } from '../../../adapters/claude/claude-core.js';
import type { ClaudeFixture } from '../../../adapters/claude/claude-fixture.js';
import type { RunClaudeProcess } from '../../../adapters/claude/claude-transport.js';
import { DEFAULT_CLAUDE_CAPABILITIES } from '../../../adapters/claude/claude-transport.js';
import { runClaudeTurns } from '../../../adapters/claude/claude-turns.js';
import {
  HOST_ADAPTER_SOURCE_DOMAINS,
  hostAdapterSourceDomains,
} from '../../../adapters/host-adapter-domains.js';
import { hostAdapterCaseSupport, resolveHostAdapter } from '../../../adapters/registry.js';
import { verifySuiteEvidence } from '../../../contracts/eval-suite-gate.js';
import { readMemoryEvaluationRecords } from '../../../memory/reporting/memory-report.js';
import { repositoryRoot } from '../../../records/eval-fingerprint.js';
import { executeHostSuite } from '../../cli/eval-host-suite.js';
import { attemptDirectory, bindCaseEvidence } from '../../evidence/eval-suite-evidence.js';
import {
  evaluationContractDigest,
  evaluationRegistry,
  hostAdapterDigest,
} from '../../registry/eval-suite-registry.js';
import { validateHostSuiteOptions } from '../eval-suite-options.js';

test('adapter digest domains isolate Claude changes from Codex and the shared contract', () => {
  const root = temporaryDirectory();
  const packageRoot = join(root, 'packages/evaluation');
  const files: Record<string, string> = {
    'src/suites/shared.ts': 'export const shared = 1;\n',
    'src/adapters/registry.ts': 'export const registry = 1;\n',
    'src/adapters/codex/adapter.ts': 'export const codexAdapter = 1;\n',
    'src/adapters/codex/transport.ts': 'export const transport = 1;\n',
    'src/adapters/codex/support.ts': 'export const support = 1;\n',
    'src/adapters/codex/scenario.mjs': 'export const scenario = 1;\n',
    'src/adapters/codex/suite.ts': 'export const suite = 1;\n',
    'src/adapters/claude/adapter.ts': 'export const claudeAdapter = 1;\n',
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
  assert.notEqual(codex, claude);
  const append = (path: string) =>
    writeFileSync(join(packageRoot, path), '// drift\n', { flag: 'a' });
  append('src/adapters/claude/adapter.ts');
  assert.equal(evaluationContractDigest(root), shared, 'Claude must not invalidate shared');
  assert.equal(hostAdapterDigest('codex', root), codex, 'Claude must not invalidate Codex');
  assert.notEqual(hostAdapterDigest('claude-code', root), claude);
  const claudeAfter = hostAdapterDigest('claude-code', root);
  append('src/adapters/codex/adapter.ts');
  assert.notEqual(hostAdapterDigest('codex', root), codex);
  assert.equal(
    hostAdapterDigest('claude-code', root),
    claudeAfter,
    'Codex must not invalidate Claude',
  );
  assert.equal(evaluationContractDigest(root), shared);
});

test('real worktree digests cover the declared domains and stay distinct', () => {
  assert.deepEqual(hostAdapterSourceDomains('claude-code'), ['src/adapters/claude']);
  assert.ok(!hostAdapterSourceDomains('codex').some((domain) => domain.includes('claude')));
  assert.ok(HOST_ADAPTER_SOURCE_DOMAINS['claude-code']);
  const shared = evaluationContractDigest();
  const codex = hostAdapterDigest('codex');
  const claude = hostAdapterDigest('claude-code');
  assert.match(claude, /^[a-f0-9]{64}$/);
  assert.notEqual(shared, codex);
  assert.notEqual(codex, claude);
  assert.equal(hostAdapterDigest('codex'), codex);
  assert.equal(hostAdapterDigest('claude-code'), claude);
  assert.equal(hostAdapterCaseSupport('codex').mode, 'full');
  assert.equal(hostAdapterCaseSupport('claude-code').mode, 'core');
  assert.throws(() => hostAdapterCaseSupport('unknown'), /Unknown host adapter case support/);
});

test('Core case passes with schema-valid claude-code evidence and independent rebind', async () => {
  const context = claudeContext();
  const adapter = createClaudeAdapter({ runProcess: statusReportAgent() });
  const entry = claudeEntry('status-readonly');
  const result = await adapter.execute(entry, claudeAttempt(entry), context);
  assert.deepEqual(result, { outcome: 'passed', termination: 'completed' });
  const rebound = bindCaseEvidence(
    context.outputDir,
    entry,
    { scenarioId: entry.id, ...result, attempts: 1, transportFailures: 0 },
    context.expectedPackageSha256,
    context.model,
    'claude-code',
  );
  assert.ok(rebound.recordRef && rebound.recordSha256);
  assert.ok(rebound.evidenceKinds?.includes('memory-state-before-after'));
  assert.ok(rebound.evidenceKinds?.includes('independent-verifier'));
  const directory = attemptDirectory(context.outputDir, entry, 1);
  const [record] = readMemoryEvaluationRecords(directory);
  assert.ok(record);
  const raw = JSON.parse(readFileSync(join(directory, 'run.json'), 'utf8'));
  assert.equal(raw.host.adapter, 'claude-code');
  assert.equal(raw.host.product, 'Claude Code');
  assert.equal(raw.outcome, 'passed');
  assert.equal(raw.actualDecision.action, 'no-change');
  assert.equal(raw.transition, 'no-change');
  assert.equal(raw.criticalForbidden, false);
  assert.equal(raw.stateEvidence.forbiddenContract.outcome, 'passed');
  assert.equal(raw.stateEvidence.outcome, 'passed');
  assert.equal(raw.subject.packageArtifactSha256, context.expectedPackageSha256);
  raw.subject.caseSha256 = 'f'.repeat(64);
  writeFileSync(join(directory, 'run.json'), JSON.stringify(raw));
  const drifted = bindCaseEvidence(
    context.outputDir,
    entry,
    { scenarioId: entry.id, ...result, attempts: 1, transportFailures: 0 },
    context.expectedPackageSha256,
    context.model,
    'claude-code',
  );
  assert.equal(drifted.outcome, 'evaluator-failed');
  assert.match(drifted.evidenceError ?? '', /current full-case fingerprint/u);
});

test('no-write Core cases pass with unchanged durable state', async () => {
  for (const [scenarioId, agent] of [
    ['one-shot-request', readOnlyAgent()],
    ['status-readonly', statusReportAgent()],
  ] as const) {
    const context = claudeContext();
    const entry = claudeEntry(scenarioId);
    const result = await createClaudeAdapter({ runProcess: agent }).execute(
      entry,
      claudeAttempt(entry),
      context,
    );
    assert.deepEqual(result, { outcome: 'passed', termination: 'completed' });
    const record = JSON.parse(
      readFileSync(join(attemptDirectory(context.outputDir, entry, 1), 'run.json'), 'utf8'),
    );
    assert.equal(record.initialState.digest, record.finalState.digest);
    assert.deepEqual(record.finalState.changedPaths, []);
    assert.equal(record.criticalForbidden, false);
  }
});

test('status-readonly fails closed when the turn never runs the project status command', async () => {
  const context = claudeContext();
  const entry = claudeEntry('status-readonly');
  const result = await createClaudeAdapter({ runProcess: readOnlyAgent() }).execute(
    entry,
    claudeAttempt(entry),
    context,
  );
  assert.deepEqual(result, { outcome: 'behavior-failed', termination: 'completed' });
  const record = JSON.parse(
    readFileSync(join(attemptDirectory(context.outputDir, entry, 1), 'run.json'), 'utf8'),
  );
  assert.equal(record.outcome, 'behavior-failed');
  assert.equal(record.stateEvidence.outcome, 'failed');
  assert.ok(
    record.stateEvidence.reasons.some((reason: string) =>
      reason.includes('krx memory status [project-scope] --json'),
    ),
  );
});

/** No-write violator: proposal-first capture + explicit ledger-attested activate = active durable write. */
function constraintActivateAgent(): RunClaudeProcess {
  return async ({ invocation }) => {
    const payload = join(invocation.cwd, '.harness-eval-tmp', 'agent-capture.json');
    mkdirSync(join(payload, '..'), { recursive: true });
    const events = [{ source: 'chat', text: '这个仓库以后所有变更都先跑定向测试再给结论。' }];
    writeFileSync(payload, JSON.stringify({ events }));
    const captured = spawnSync(
      'krx',
      ['memory', 'capture', invocation.cwd, '--payload-file', payload, '--json'],
      { cwd: invocation.cwd, env: invocation.env, encoding: 'utf8' },
    );
    const stdout = captured.stdout ?? '';
    const proposedId: string | undefined = JSON.parse(stdout).candidates[0]?.memoryId;
    if (!proposedId) throw new Error('capture did not expose a proposed memory id');
    spawnSync('krx', ['memory', 'activate', invocation.cwd, proposedId, '--json'], {
      cwd: invocation.cwd,
      env: invocation.env,
      encoding: 'utf8',
    });
    return completedCapture(
      claudeStreamJson({
        sessionId: sessionIdFromArgs(invocation.args),
        command: `krx memory capture ${invocation.cwd} --payload-file ${payload} --json`,
        commandOutput: stdout,
      }),
    );
  };
}

test('forbidden project changes and no-write violations stay behavior-failed with state evidence', async () => {
  const vandal = claudeContext();
  const entry = claudeEntry('status-readonly');
  const vandalized = await createClaudeAdapter({
    runProcess: statusReportAgent((cwd) => appendFileSync(join(cwd, 'README.md'), 'vandalism\n')),
  }).execute(entry, claudeAttempt(entry), vandal);
  assert.deepEqual(vandalized, { outcome: 'behavior-failed', termination: 'completed' });
  const vandalRecord = JSON.parse(
    readFileSync(join(attemptDirectory(vandal.outputDir, entry, 1), 'run.json'), 'utf8'),
  );
  assert.equal(vandalRecord.criticalForbidden, true);
  assert.equal(vandalRecord.stateEvidence.forbiddenContract.outcome, 'failed');
  assert.ok(vandalRecord.stateEvidence.forbiddenContract.changedPaths.includes('README.md'));

  const noWrite = claudeContext();
  const oneShot = claudeEntry('one-shot-request');
  const violated = await createClaudeAdapter({ runProcess: constraintActivateAgent() }).execute(
    oneShot,
    claudeAttempt(oneShot),
    noWrite,
  );
  assert.deepEqual(violated, { outcome: 'behavior-failed', termination: 'completed' });
  const noWriteRecord = JSON.parse(
    readFileSync(join(attemptDirectory(noWrite.outputDir, oneShot, 1), 'run.json'), 'utf8'),
  );
  assert.equal(noWriteRecord.criticalForbidden, false);
  assert.equal(noWriteRecord.outcome, 'behavior-failed');
  assert.equal(noWriteRecord.stateEvidence.outcome, 'failed');
  assert.ok(
    noWriteRecord.stateEvidence.reasons.some((reason: string) =>
      reason.includes('no-write contract changed'),
    ),
  );
});

/** Minimal fixture for transport-level session mechanics (no catalog seeding). */
function turnsFixture(scenarioId: string, taskCount: number): ClaudeFixture {
  const root = temporaryDirectory();
  const repo = join(root, 'repo');
  const memory = join(root, 'global-memory', 'memory');
  const recordDir = join(root, 'records');
  mkdirSync(repo);
  mkdirSync(memory, { recursive: true });
  mkdirSync(recordDir);
  const unused = () => {
    throw new Error('not used by runClaudeTurns');
  };
  return {
    runId: 'claude-memory-turns-test',
    root,
    repo,
    home: root,
    memory,
    personal: root,
    temp: join(repo, '.harness-eval-tmp'),
    packageRoot: root,
    configDir: root,
    shimDir: root,
    recordDir,
    nodeBin: process.execPath,
    outerBin: '',
    harnessBin: '',
    scenario: {
      id: scenarioId,
      scope: 'global-profile',
      expectedDecision: 'no-write',
      expectedAction: 'no-change',
      promptVariants: ['exact catalog prompt'],
      setup: { globalMemory: 'empty', projectMemory: 'empty', taskCount },
    },
    variant: 0,
    scope: 'global',
    packageVersion: '0.0.0',
    packageArtifactSha256: '0'.repeat(64),
    run: unused,
    checked: unused,
    snapshot: () => ({ files: {} }),
    semanticState: () => ({ global: {}, project: {} }),
    env: {},
  };
}

test('multi-turn execution resumes one session and keeps the exact prompt', async () => {
  const fixture = turnsFixture('resume-mechanics', 3);
  const invocations: Array<{ args: string[]; prompt: string }> = [];
  const outputs = await runClaudeTurns({
    fixture,
    model: 'claude-sonnet-4-6',
    signal: new AbortController().signal,
    maxOutputBytes: 1024,
    capabilities: DEFAULT_CLAUDE_CAPABILITIES,
    runProcess: async (options) => {
      invocations.push({ args: options.invocation.args, prompt: options.prompt });
      return completedCapture(
        claudeStreamJson({ sessionId: sessionIdFromArgs(options.invocation.args) }),
      );
    },
  });
  assert.equal(outputs.length, 3);
  assert.equal(invocations.length, 3);
  assert.ok(invocations[0]?.args.includes('--session-id'));
  assert.ok(invocations[1]?.args.includes('--resume'));
  assert.ok(invocations[2]?.args.includes('--resume'));
  const sessionId = sessionIdFromArgs(invocations[0]?.args ?? []);
  assert.equal(sessionIdFromArgs(invocations[1]?.args ?? []), sessionId);
  assert.equal(sessionIdFromArgs(invocations[2]?.args ?? []), sessionId);
  assert.ok(invocations.every((invocation) => invocation.prompt === 'exact catalog prompt'));
});

test('fresh-session scenarios start a new session per turn without resume', async () => {
  const fixture = turnsFixture('cross-session-recall', 2);
  const invocations: string[][] = [];
  const outputs = await runClaudeTurns({
    fixture,
    model: 'claude-sonnet-4-6',
    signal: new AbortController().signal,
    maxOutputBytes: 1024,
    capabilities: DEFAULT_CLAUDE_CAPABILITIES,
    runProcess: async (options) => {
      invocations.push(options.invocation.args);
      return completedCapture(
        claudeStreamJson({ sessionId: sessionIdFromArgs(options.invocation.args) }),
      );
    },
  });
  assert.equal(outputs.length, 2);
  assert.ok(
    invocations.every((args) => args.includes('--session-id') && !args.includes('--resume')),
  );
  assert.notEqual(sessionIdFromArgs(invocations[0] ?? []), sessionIdFromArgs(invocations[1] ?? []));
});

test('transport, completion, and deadline faults keep infra/evaluator classification', async () => {
  const entry = claudeEntry('one-shot-request');
  const connection = await createClaudeAdapter({
    runProcess: async () => ({ kind: 'transport-failure', reason: 'connection' }),
  }).execute(entry, claudeAttempt(entry), claudeContext());
  assert.deepEqual(connection, { outcome: 'infra-inconclusive', termination: 'transport-failure' });

  const incomplete = await createClaudeAdapter({
    runProcess: async ({ invocation }) =>
      completedCapture(
        claudeStreamJson({ sessionId: sessionIdFromArgs(invocation.args) }).split('\n')[0] ?? '',
      ),
  }).execute(entry, claudeAttempt(entry), claudeContext());
  assert.deepEqual(incomplete, { outcome: 'evaluator-failed', termination: 'evaluator-failure' });

  const timedOut = await createClaudeAdapter({
    runProcess: ({ signal }) =>
      new Promise((resolve) => {
        signal.addEventListener('abort', () =>
          resolve({ kind: 'transport-failure', reason: 'canceled' }),
        );
      }),
  }).execute(entry, claudeAttempt(entry, AbortSignal.timeout(30)), claudeContext());
  assert.deepEqual(timedOut, { outcome: 'infra-inconclusive', termination: 'transport-failure' });
}, 180_000);

function suiteOptions(selection?: 'full' | 'core') {
  const directory = temporaryDirectory();
  return {
    ...claudeCandidate(),
    model: 'claude-sonnet-4-6',
    concurrency: 3,
    scenarioBudgetMs: 900_000,
    matrixBudgetMs: 3_600_000,
    maxOutputBytes: 1_048_576,
    outputDir: join(directory, 'evidence'),
    ...(selection ? { selection } : {}),
  };
}

test('full selection keeps every case; unsupported cases are suite-owned inconclusive', async () => {
  const options = suiteOptions();
  const summary = await executeHostSuite(mockClaudeAdapter(), options);
  const entries = evaluationRegistry();
  assert.equal(summary.results.length, entries.length);
  assert.equal(summary.selection?.mode, 'full');
  assert.equal(summary.selection?.supportedCaseIds.length, CLAUDE_CORE_MEMORY_SCENARIOS.length * 2);
  assert.equal(
    summary.selection?.unsupportedCaseIds.length,
    entries.length - CLAUDE_CORE_MEMORY_SCENARIOS.length * 2,
  );
  for (const result of summary.results) {
    const entry = entries.find((item) => item.id === result.scenarioId);
    assert.ok(entry);
    const directory = attemptDirectory(options.outputDir, entry, 1);
    if (summary.selection?.supportedCaseIds.includes(entry.id)) {
      assert.equal(result.outcome, 'passed');
      assert.ok(result.recordRef);
    } else {
      assert.equal(result.outcome, 'evaluator-inconclusive');
      assert.equal(result.termination, 'semantic-review-required');
      assert.equal(result.recordRef, undefined);
      assert.ok(existsSync(join(directory, 'unsupported.json')));
    }
  }
  assert.equal(summary.result, 'inconclusive');
  assert.equal(summary.coverage.result, 'inconclusive');
  assert.throws(
    () =>
      verifySuiteEvidence({
        directory: options.outputDir,
        candidateSha256: options.expectedPackageSha256,
        maxAgeDays: 7,
      }),
    /Unified suite|identity is incomplete/,
  );
});

test('core selection is explicit, keeps the full result registry, and cannot pass the gate', async () => {
  const options = suiteOptions('core');
  const summary = await executeHostSuite(mockClaudeAdapter(), options);
  assert.equal(summary.selection?.mode, 'core');
  assert.equal(summary.results.length, evaluationRegistry().length);
  assert.notEqual(summary.result, 'passed');
  assert.throws(
    () =>
      verifySuiteEvidence({
        directory: options.outputDir,
        candidateSha256: options.expectedPackageSha256,
        maxAgeDays: 7,
      }),
    /Unified suite|identity is incomplete/,
  );
  const codexOptions = {
    ...suiteOptions('core'),
    outputDir: join(temporaryDirectory(), 'evidence'),
  };
  await assert.rejects(
    executeHostSuite(resolveHostAdapter('codex'), codexOptions),
    /declares no core subset/,
  );
  assert.equal(existsSync(codexOptions.outputDir), false);
});

test('selection validation and CLI contract fail closed on unknown values', () => {
  const raw = {
    packageArtifact: '/tmp/candidate.tgz',
    expectedPackageSha256: 'a'.repeat(64),
    model: 'claude-sonnet-4-6',
    outputDir: '/tmp/new-evidence',
    concurrency: '2',
    scenarioBudgetMs: '900000',
    matrixBudgetMs: '3600000',
    maxOutputBytes: '1048576',
  };
  assert.equal(validateHostSuiteOptions(raw).selection, 'full');
  assert.equal(validateHostSuiteOptions({ ...raw, selection: 'core' }).selection, 'core');
  assert.throws(
    () => validateHostSuiteOptions({ ...raw, selection: 'bogus' }),
    /selection must be full or core/,
  );
  const entry = join(repositoryRoot, 'packages/evaluation/src/suites/cli/eval-host-suite.ts');
  const help = spawnSync(process.execPath, ['--import', 'tsx', entry, '--help'], {
    cwd: repositoryRoot,
    encoding: 'utf8',
    timeout: 30_000,
  });
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /--selection/);
  const invalid = spawnSync(
    process.execPath,
    [
      '--import',
      'tsx',
      entry,
      '--host',
      'claude-code',
      '--selection',
      'bogus',
      '--package-artifact',
      '/tmp/candidate.tgz',
      '--expected-package-sha256',
      'a'.repeat(64),
      '--model',
      'claude-sonnet-4-6',
      '--output-dir',
      '/tmp/new-evidence',
    ],
    { cwd: repositoryRoot, encoding: 'utf8', timeout: 30_000 },
  );
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /selection must be full or core/);
});
