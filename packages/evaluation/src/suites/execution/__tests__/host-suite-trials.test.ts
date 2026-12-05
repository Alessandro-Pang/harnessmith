import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import { temporaryDirectory } from '../../../__tests__/run-fixture.js';
import { mockClaudeAdapter } from '../../../adapters/claude/__tests__/claude-suite-mock.js';
import { claudeCandidate } from '../../../adapters/claude/__tests__/claude-test-helpers.js';
import type { HostAdapter } from '../../../adapters/host-adapter.js';
import type { HostEvalScenarioResult } from '../../../planning/eval-runner.js';
import { repositoryRoot } from '../../../records/eval-fingerprint.js';
import { evaluationRegistry } from '../../registry/eval-suite-registry.js';
import { type HostSuiteOptions, validateHostSuiteTrials } from '../eval-suite-options.js';
import { executeHostSuite, type HostSuiteSummary } from '../host-suite-executor.js';
import {
  type HostSuiteTrialExecutor,
  type HostSuiteTrialReport,
  runHostSuiteTrials,
} from '../host-suite-trials.js';

const digest = (content: string | Buffer) => createHash('sha256').update(content).digest('hex');

function stubAdapter(): HostAdapter {
  return {
    id: 'stub-host',
    reasoningEffort: 'medium',
    probe: async () => ({ available: true, version: 'stub 1.0.0' }),
    execute: async () => {
      throw new Error('the trial runner must never execute cases itself');
    },
  };
}

function stubOptions(): HostSuiteOptions {
  return {
    ...claudeCandidate(),
    model: 'stub-model',
    concurrency: 2,
    scenarioBudgetMs: 900_000,
    matrixBudgetMs: 3_600_000,
    maxOutputBytes: 1_048_576,
    outputDir: join(temporaryDirectory(), 'trials-root'),
    selection: 'full',
  };
}

function caseResult(
  scenarioId: string,
  outcome: HostEvalScenarioResult['outcome'],
): HostEvalScenarioResult {
  const termination =
    outcome === 'passed' || outcome === 'behavior-failed'
      ? 'completed'
      : outcome === 'infra-inconclusive'
        ? 'transport-failure'
        : outcome === 'evaluator-failed'
          ? 'evaluator-failure'
          : outcome === 'infra-blocked'
            ? 'circuit-open'
            : 'semantic-review-required';
  return { scenarioId, outcome, termination, attempts: 1, transportFailures: 0 };
}

function stubSummary(
  options: HostSuiteOptions,
  results: HostEvalScenarioResult[],
  result: HostSuiteSummary['result'],
  overrides: Partial<HostSuiteSummary> = {},
): HostSuiteSummary {
  return {
    schemaVersion: 3,
    recordType: 'host-evaluation-suite',
    candidateSha256: options.expectedPackageSha256,
    contractSha256: 'c'.repeat(64),
    adapterSha256: 'd'.repeat(64),
    host: {
      adapter: 'stub-host',
      version: 'stub 1.0.0',
      model: options.model,
      reasoningEffort: 'medium',
    },
    startedAt: '2026-12-05T00:00:00.000Z',
    finishedAt: '2026-12-05T00:01:00.000Z',
    promptRoute: { result: 'passed' } as unknown as HostSuiteSummary['promptRoute'],
    coverage: { result: 'passed' } as unknown as HostSuiteSummary['coverage'],
    circuitOpen: false,
    results,
    artifacts: [],
    result,
    ...overrides,
  };
}

/** Records every invocation and persists the exact canonical summary it returns. */
function recordingExecutor(
  summaries: HostSuiteSummary[],
  calls: HostSuiteOptions[],
): HostSuiteTrialExecutor {
  return async (_adapter, options) => {
    const index = calls.length;
    calls.push(options);
    const summary = summaries[index];
    if (!summary) throw new Error(`unexpected trial invocation ${index + 1}`);
    mkdirSync(options.outputDir, { recursive: true });
    writeFileSync(
      join(options.outputDir, 'suite-summary.json'),
      `${JSON.stringify(summary, null, 2)}\n`,
    );
    return summary;
  };
}

function readReport(root: string): HostSuiteTrialReport {
  return JSON.parse(readFileSync(join(root, 'trial-report.json'), 'utf8')) as HostSuiteTrialReport;
}

test('validateHostSuiteTrials defaults to 1 and rejects out-of-range or fractional counts', () => {
  assert.equal(validateHostSuiteTrials(undefined), 1);
  assert.equal(validateHostSuiteTrials('1'), 1);
  assert.equal(validateHostSuiteTrials('10'), 10);
  for (const value of ['0', '11', '-1', '2.5', 'abc', '']) {
    assert.throws(() => validateHostSuiteTrials(value), /trials must be an integer from 1 to 10/u);
  }
});

test('the trial runner refuses trials=1 so the default path stays executeHostSuite', async () => {
  const options = stubOptions();
  const calls: HostSuiteOptions[] = [];
  const executor = recordingExecutor([], calls);
  for (const trials of [1, 0, 11, 2.5, Number.NaN]) {
    await assert.rejects(
      runHostSuiteTrials(stubAdapter(), options, trials, executor),
      /trials must be an integer from 2 to 10/u,
    );
  }
  assert.equal(calls.length, 0);
  assert.equal(existsSync(options.outputDir), false);
});

test('the trial runner requires an absent output directory and never touches an existing one', async () => {
  const options = stubOptions();
  mkdirSync(options.outputDir, { recursive: true });
  writeFileSync(join(options.outputDir, 'keep.txt'), 'user data');
  const calls: HostSuiteOptions[] = [];
  await assert.rejects(
    runHostSuiteTrials(stubAdapter(), options, 3, recordingExecutor([], calls)),
    /must not already exist/u,
  );
  assert.equal(calls.length, 0);
  assert.deepEqual(readdirSync(options.outputDir), ['keep.txt']);
});

test('N>1 runs isolated trial-N suites and writes only an advisory report at the root', async () => {
  const options = stubOptions();
  const root = options.outputDir;
  const alpha = 'memory:alpha:0';
  const beta = 'behavior:beta';
  const summaries = [
    stubSummary(options, [caseResult(alpha, 'passed'), caseResult(beta, 'passed')], 'passed'),
    stubSummary(
      options,
      [caseResult(alpha, 'behavior-failed'), caseResult(beta, 'passed')],
      'failed',
    ),
    stubSummary(
      options,
      [caseResult(alpha, 'passed'), caseResult(beta, 'infra-inconclusive')],
      'inconclusive',
    ),
  ];
  const calls: HostSuiteOptions[] = [];
  const report = await runHostSuiteTrials(
    stubAdapter(),
    options,
    3,
    recordingExecutor(summaries, calls),
  );

  assert.equal(calls.length, 3);
  for (const [index, call] of calls.entries()) {
    assert.equal(call.outputDir, join(root, `trial-${index + 1}`));
    assert.deepEqual({ ...call, outputDir: '' }, { ...options, outputDir: '' });
  }
  assert.deepEqual(readdirSync(root).sort(), [
    'trial-1',
    'trial-2',
    'trial-3',
    'trial-report.json',
  ]);
  assert.equal(existsSync(join(root, 'suite-summary.json')), false);
  for (let trial = 1; trial <= 3; trial += 1) {
    assert.ok(existsSync(join(root, `trial-${trial}`, 'suite-summary.json')));
  }

  assert.equal(report.schemaVersion, 1);
  assert.equal(report.recordType, 'host-evaluation-trial-report');
  assert.equal(report.advisory, true);
  assert.equal(report.releaseGate, false);
  assert.equal(report.candidateSha256, options.expectedPackageSha256);
  assert.equal(report.host.adapter, 'stub-host');
  assert.equal(report.host.model, 'stub-model');
  assert.equal(report.trials, 3);
  assert.equal(report.result, 'failed');
  assert.equal(report.measurement.tokens, 'not-measured');
  assert.equal(report.measurement.cost, 'not-measured');
  assert.equal(report.trialSuites.length, 3);
  for (const [index, reference] of report.trialSuites.entries()) {
    assert.equal(reference.trial, index + 1);
    assert.equal(reference.suiteSummaryRef, `trial-${index + 1}/suite-summary.json`);
    assert.equal(reference.result, summaries[index]?.result);
    const bytes = readFileSync(join(root, reference.suiteSummaryRef));
    assert.equal(reference.suiteSummarySha256, digest(bytes));
  }

  const byId = new Map(report.statistics?.cases.map((entry) => [entry.scenarioId, entry]));
  assert.deepEqual(byId.get(alpha), {
    scenarioId: alpha,
    family: 'memory',
    passed: 2,
    conclusive: 3,
    passRate: 2 / 3,
    allTrialsPassed: false,
    passPower: 0,
  });
  assert.deepEqual(byId.get(beta), {
    scenarioId: beta,
    family: 'behavior',
    passed: 2,
    conclusive: 2,
    passRate: 1,
    allTrialsPassed: false,
    passPower: null,
  });
  const memory = report.statistics?.families.find((entry) => entry.family === 'memory');
  assert.equal(memory?.passed, 2);
  assert.equal(memory?.conclusive, 3);
  const persisted = readReport(root);
  assert.deepEqual(persisted, report);
});

test('all configured trials passing yields a passed advisory report with pass^k = 1', async () => {
  const options = stubOptions();
  const summaries = [
    stubSummary(options, [caseResult('reasoning:alpha', 'passed')], 'passed'),
    stubSummary(options, [caseResult('reasoning:alpha', 'passed')], 'passed'),
  ];
  const report = await runHostSuiteTrials(
    stubAdapter(),
    options,
    2,
    recordingExecutor(summaries, []),
  );
  assert.equal(report.result, 'passed');
  const entry = report.statistics?.cases[0];
  assert.equal(entry?.allTrialsPassed, true);
  assert.equal(entry?.passPower, 1);
  const family = report.statistics?.families[0];
  assert.equal(family?.conclusive, 2);
  assert.ok(family?.wilson95 && Math.abs(family.wilson95.lower - 0.3423802) < 1e-4);
});

test('an executor failure persists a partial failed report and rethrows the original error', async () => {
  const options = stubOptions();
  const root = options.outputDir;
  const calls: HostSuiteOptions[] = [];
  const executor: HostSuiteTrialExecutor = async (adapter, trialOptions) => {
    if (calls.length === 1) throw new Error('transport exploded');
    return recordingExecutor(
      [stubSummary(options, [caseResult('memory:alpha:0', 'passed')], 'passed')],
      calls,
    )(adapter, trialOptions);
  };
  await assert.rejects(
    runHostSuiteTrials(stubAdapter(), options, 3, executor),
    /transport exploded/u,
  );
  assert.equal(existsSync(join(root, 'suite-summary.json')), false);
  const report = readReport(root);
  assert.equal(report.result, 'failed');
  assert.equal(report.error, 'transport exploded');
  assert.equal(report.trialSuites.length, 1);
  assert.equal(report.statistics, null);
  assert.equal(report.advisory, true);
  assert.equal(report.releaseGate, false);
});

test('candidate, adapter, or digest drift between trials fails closed', async () => {
  const options = stubOptions();
  const good = stubSummary(options, [caseResult('memory:alpha:0', 'passed')], 'passed');
  const drifted = stubSummary(options, [caseResult('memory:alpha:0', 'passed')], 'passed', {
    candidateSha256: 'e'.repeat(64),
  });
  await assert.rejects(
    runHostSuiteTrials(stubAdapter(), options, 2, recordingExecutor([good, drifted], [])),
    /candidate/u,
  );
  const contractDrift = stubSummary(options, [caseResult('memory:alpha:0', 'passed')], 'passed', {
    contractSha256: 'f'.repeat(64),
  });
  await assert.rejects(
    runHostSuiteTrials(
      stubAdapter(),
      { ...options, outputDir: join(temporaryDirectory(), 'root') },
      2,
      recordingExecutor([good, contractDrift], []),
    ),
    /digest/u,
  );
  assert.equal(existsSync(join(options.outputDir, 'suite-summary.json')), false);
});

test('a persisted trial summary that disagrees with the executor result fails closed', async () => {
  const options = stubOptions();
  const executor: HostSuiteTrialExecutor = async (_adapter, trialOptions) => {
    const summary = stubSummary(options, [caseResult('memory:alpha:0', 'passed')], 'passed');
    mkdirSync(trialOptions.outputDir, { recursive: true });
    writeFileSync(
      join(trialOptions.outputDir, 'suite-summary.json'),
      JSON.stringify({ ...summary, result: 'failed' }),
    );
    return summary;
  };
  await assert.rejects(runHostSuiteTrials(stubAdapter(), options, 2, executor), /disagree/u);
});

test('duplicate cases or drifting case sets inside trial summaries fail closed', async () => {
  const options = stubOptions();
  const duplicate = stubSummary(
    options,
    [caseResult('memory:alpha:0', 'passed'), caseResult('memory:alpha:0', 'passed')],
    'passed',
  );
  await assert.rejects(
    runHostSuiteTrials(stubAdapter(), options, 2, recordingExecutor([duplicate, duplicate], [])),
    /duplicate/u,
  );
  const one = stubSummary(options, [caseResult('memory:alpha:0', 'passed')], 'passed');
  const two = stubSummary(
    options,
    [caseResult('memory:alpha:0', 'passed'), caseResult('behavior:beta', 'passed')],
    'passed',
  );
  await assert.rejects(
    runHostSuiteTrials(
      stubAdapter(),
      { ...options, outputDir: join(temporaryDirectory(), 'root') },
      2,
      recordingExecutor([one, two], []),
    ),
    /case set/u,
  );
});

test('real executeHostSuite trials stay canonical per trial and advisory at the root', async () => {
  const options = { ...stubOptions(), model: 'claude-sonnet-4-6' };
  const root = options.outputDir;
  const report = await runHostSuiteTrials(mockClaudeAdapter(), options, 2);
  const entries = evaluationRegistry();

  assert.equal(existsSync(join(root, 'suite-summary.json')), false);
  assert.ok(existsSync(join(root, 'trial-report.json')));
  assert.equal(report.advisory, true);
  assert.equal(report.releaseGate, false);
  assert.equal(report.result, 'failed', 'the mock full selection is inconclusive, never a pass');
  assert.equal(report.trialSuites.length, 2);

  const baseline = await executeHostSuite(mockClaudeAdapter(), {
    ...options,
    outputDir: join(temporaryDirectory(), 'baseline'),
  });
  for (const reference of report.trialSuites) {
    const bytes = readFileSync(join(root, reference.suiteSummaryRef));
    assert.equal(reference.suiteSummarySha256, digest(bytes));
    const summary = JSON.parse(bytes.toString('utf8')) as HostSuiteSummary;
    assert.equal(summary.schemaVersion, 3);
    assert.equal(summary.recordType, 'host-evaluation-suite');
    assert.deepEqual(Object.keys(summary).sort(), Object.keys(baseline).sort());
    assert.equal(summary.results.length, entries.length);
    assert.equal(new Set(summary.results.map((result) => result.scenarioId)).size, entries.length);
    assert.equal(summary.candidateSha256, options.expectedPackageSha256);
  }

  const byId = new Map(report.statistics?.cases.map((entry) => [entry.scenarioId, entry]));
  assert.equal(byId.size, entries.length);
  for (const entry of entries) {
    const statistics = byId.get(entry.id);
    assert.ok(statistics, `missing statistics for ${entry.id}`);
    const supported = baseline.selection?.supportedCaseIds.includes(entry.id) ?? false;
    if (supported) {
      assert.equal(statistics.allTrialsPassed, true);
      assert.equal(statistics.passPower, 1);
    } else {
      assert.equal(statistics.conclusive, 0);
      assert.equal(statistics.allTrialsPassed, false);
      assert.equal(statistics.passPower, null);
    }
  }
});

test('the host suite CLI exposes --trials (default 1) and rejects invalid counts fail closed', () => {
  const entry = join(repositoryRoot, 'packages/evaluation/src/suites/cli/eval-host-suite.ts');
  const help = spawnSync(process.execPath, ['--import', 'tsx', entry, '--help'], {
    cwd: repositoryRoot,
    encoding: 'utf8',
    timeout: 30_000,
  });
  assert.equal(help.status, 0, help.stderr);
  const helpText = help.stdout.replace(/\s+/gu, ' ');
  assert.match(helpText, /--trials <count>/u);
  assert.match(helpText, /default: "1"/u);
  for (const trials of ['0', '11', '2.5']) {
    const invalid = spawnSync(
      process.execPath,
      [
        '--import',
        'tsx',
        entry,
        '--host',
        'claude-code',
        '--trials',
        trials,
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
    assert.match(invalid.stderr, /trials must be an integer from 1 to 10/u);
  }
});
