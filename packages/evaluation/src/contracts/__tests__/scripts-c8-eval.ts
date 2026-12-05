import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { coverToolCatalog } from '../../../../../scripts/preflight/__tests__/tool-catalog-c8-eval.js';
import { writeCandidateTarball } from '../../__tests__/tarball-fixture.js';
import { coverCodexSupport } from '../../adapters/codex/__tests__/scripts-c8-codex-support.js';
import type { HostAdapter } from '../../adapters/host-adapter.js';
import {
  comparePromptRouteBenchmarks,
  runPromptRouteBenchmark,
} from '../../benchmarks/prompt-route/prompt-route-benchmark-lib.js';
import {
  buildSemanticJudgePrompt,
  parseAgentJson,
  validateSemanticJudgeOutput,
} from '../../judges/semantic-review.js';
import {
  coverMemoryFixtures,
  coverMemoryReport,
  coverMemoryState,
} from '../../memory/__tests__/scripts-c8-memory.js';
import { coverMemoryContract } from '../../memory/contract/__tests__/scripts-c8-memory-contract.js';
import { isTestCatThenXxd } from '../../reasoning/reasoning-no-mode-test-xxd.js';
import { evaluationFingerprint, repositoryRoot } from '../../records/eval-fingerprint.js';
import {
  aggregateTrialStatistics,
  isConclusiveTrialOutcome,
  passPowerEstimate,
  wilson95Interval,
} from '../../reporting/eval-trial-statistics.js';
import type { SuiteCaseResult } from '../../suites/evidence/eval-suite-evidence.js';
import type { HostSuiteOptions } from '../../suites/execution/eval-suite-options.js';
import type { HostSuiteSummary } from '../../suites/execution/host-suite-executor.js';
import { runHostSuiteTrials } from '../../suites/execution/host-suite-trials.js';
import { evaluationRegistry } from '../../suites/registry/eval-suite-registry.js';
import { evaluateCapabilityCoverage } from '../capability-coverage.js';
import { evaluateCoverage } from '../eval-coverage.js';
import { verifySuiteEvidence } from '../eval-suite-gate.js';
import { suiteGateResult } from '../eval-suite-result.js';
import { validatePullRequest } from '../pr-contract.js';

function coverPullRequest(): void {
  assert.ok(validatePullRequest({ title: 'nope', body: '', headRef: 'main' }).length > 0);
  assert.ok(
    validatePullRequest({
      title: 'feat(search): add index',
      body: 'Closes #12',
      headRef: 'feat/99-other',
    }).some((error) => error.includes('#99')),
  );
  const clean = validatePullRequest({
    title: 'feat(search): add index',
    body: [
      '## Summary / 变更说明',
      '',
      '## Related Issue / 关联 Issue',
      'Closes #12',
      '',
      '## Verification / 验证',
      '',
      '## Checklist / 检查清单',
    ].join('\n'),
    headRef: 'feat/12-indexed-search',
  });
  assert.deepEqual(clean, []);
  assert.deepEqual(
    validatePullRequest({
      title: 'chore: bump',
      body: [
        '## Summary / 变更说明',
        'Closes #1',
        '## Related Issue / 关联 Issue',
        '## Verification / 验证',
        '## Checklist / 检查清单',
      ].join('\n'),
      headRef: 'dependabot/npm_and_yarn/left-pad-1.0.0',
    }),
    [],
  );
}

function coverCoverageAndSuite(): void {
  const empty = evaluateCoverage();
  assert.equal(empty.version, 2);
  assert.deepEqual(empty.memory.missing, []);
  const entries = evaluationRegistry();
  const results: SuiteCaseResult[] = entries
    .filter((entry) => entry.implemented)
    .map((entry) => ({
      scenarioId: entry.id,
      outcome: 'passed',
      termination: 'completed',
      attempts: 1,
      transportFailures: 0,
      recordRef: `local:${entry.id}`,
      recordSha256: 'a'.repeat(64),
      evidenceKinds: ['transcript', 'diff', 'observation', 'memory-state'],
    }));
  const measured = evaluateCoverage(results, entries);
  assert.ok(measured.memory.unmeasured.length < empty.memory.unmeasured.length);
  const capabilities = evaluateCapabilityCoverage(results);
  assert.ok(capabilities.required.length > 0);
  assert.equal(
    capabilities.covered.length +
      capabilities.missing.length +
      capabilities.inconclusive.length +
      capabilities.unsupported.length,
    capabilities.required.length,
  );
  const benchmark = runPromptRouteBenchmark();
  const baseline = { ...benchmark, candidateDigest: `sha256:${'f'.repeat(64)}` };
  const comparison = comparePromptRouteBenchmarks(benchmark, baseline);
  assert.equal(comparison.sameInput, true);
  assert.deepEqual(new Set(Object.values(comparison.metricDeltas)), new Set([0]));
  assert.throws(
    () =>
      comparePromptRouteBenchmarks(benchmark, {
        ...baseline,
        inputDigest: `sha256:${'0'.repeat(64)}`,
      }),
    /same corpus inputs/iu,
  );
  const gate = suiteGateResult(
    {
      results: [{ scenarioId: 'progressive-disclosure', outcome: 'passed' }],
      host: { adapter: 'codex' },
    } as Parameters<typeof suiteGateResult>[0],
    { packageArtifactSha256: 'pkg', behaviorSha256: 'beh' },
    7,
    ['codex'],
  );
  assert.equal(gate.valid, true);
  assert.deepEqual(gate.evidence.infraBlocked, []);
  assert.throws(
    () =>
      verifySuiteEvidence({
        directory: '/tmp/kyrbis-missing-suite',
        candidateSha256: 'a'.repeat(64),
        maxAgeDays: 7,
      }),
    /complete unified evaluation suite record is required/i,
  );
}

function coverSemanticReview(): void {
  const criteria = [
    {
      criterionId: 'pass-1',
      criterion: 'The persisted state reflects the requested preference',
      evidenceRefs: ['state'],
      task: 'profile',
    },
  ];
  const evidence = [
    { ref: 'state', content: 'profile key=communication.ordering value=risk-first' },
  ];
  const prompt = buildSemanticJudgePrompt(criteria, evidence);
  assert.match(prompt, /Return one JSON object/);
  assert.equal(parseAgentJson('not-json'), null);
  assert.equal(parseAgentJson('{"type":"other"}'), null);
  assert.deepEqual(
    parseAgentJson(
      JSON.stringify({
        type: 'item.completed',
        item: {
          type: 'agent_message',
          text: '{"decisions":[]}',
        },
      }),
    ),
    { decisions: [] },
  );
  assert.equal(
    parseAgentJson(
      JSON.stringify({
        type: 'item.completed',
        item: { type: 'agent_message', text: '```json\n{}\n```' },
      }),
    ),
    null,
  );
  assert.ok(validateSemanticJudgeOutput(null, [], evidence).errors.length > 0);
  assert.ok(validateSemanticJudgeOutput(null, criteria, evidence).errors.length > 0);
  const valid = validateSemanticJudgeOutput(
    {
      decisions: [
        {
          criterionId: 'pass-1',
          status: 'passed',
          evidence: [{ ref: 'state', excerpt: 'profile key=communication.ordering' }],
          rationale: 'The state contains the requested key.',
        },
      ],
    },
    criteria,
    evidence,
  );
  assert.equal(valid.errors.length, 0);
  assert.ok(
    validateSemanticJudgeOutput({ decisions: [{ criterionId: 'pass-1' }] }, criteria, evidence)
      .errors.length > 0,
  );
  assert.ok(
    validateSemanticJudgeOutput(
      { decisions: [{ criterionId: 'missing', status: 'passed', evidence: [], rationale: 'x' }] },
      criteria,
      evidence,
    ).errors.length > 0,
  );
}

function coverTrialStatistics(): void {
  assert.equal(isConclusiveTrialOutcome('passed'), true);
  assert.equal(isConclusiveTrialOutcome('infra-inconclusive'), false);
  const interval = wilson95Interval(1, 2);
  assert.ok(interval && interval.lower > 0 && interval.upper < 1);
  assert.equal(passPowerEstimate(1, 2, 1), 0.5);
  const statistics = aggregateTrialStatistics({
    trials: 1,
    observations: [{ trial: 1, scenarioId: 'memory:alpha:0', family: 'memory', outcome: 'passed' }],
  });
  assert.equal(statistics.cases[0]?.allTrialsPassed, true);
  assert.equal(statistics.families[0]?.passRate, 1);
}

function coverNoModeTestXxd(): void {
  const repo = '/fixture/repo';
  const target = join(repo, '.harness-eval/fixtures/simple.txt');
  const first = 'test "$(cat .harness-eval/fixtures/simple.txt)" = "ready"';
  const segments = [first, 'xxd .harness-eval/fixtures/simple.txt'];
  const output = '00000000: 7265 6164 790a                           ready.\n';
  assert.equal(isTestCatThenXxd(first, segments, output, target, 'ready\n', repo), true);
}

async function coverTrialRunner(): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-c8-trials-'));
  const packageArtifact = join(root, 'candidate.tgz');
  writeCandidateTarball(packageArtifact, repositoryRoot);
  const candidate = {
    packageArtifact,
    expectedPackageSha256: evaluationFingerprint(packageArtifact).packageArtifactSha256,
  };
  const adapter: HostAdapter = {
    id: 'stub-host',
    reasoningEffort: 'medium',
    probe: async () => ({ available: true, version: 'stub 1.0.0' }),
    execute: async () => {
      throw new Error('the trial wrapper delegates all case execution');
    },
  };
  const options: HostSuiteOptions = {
    ...candidate,
    model: 'stub-model',
    concurrency: 1,
    scenarioBudgetMs: 900_000,
    matrixBudgetMs: 3_600_000,
    maxOutputBytes: 1_048_576,
    outputDir: join(root, 'trial-root'),
    selection: 'full',
  };
  const report = await runHostSuiteTrials(adapter, options, 2, async (_adapter, trialOptions) => {
    const summary = {
      schemaVersion: 3,
      recordType: 'host-evaluation-suite',
      candidateSha256: trialOptions.expectedPackageSha256,
      contractSha256: 'c'.repeat(64),
      adapterSha256: 'd'.repeat(64),
      host: {
        adapter: 'stub-host',
        version: 'stub 1.0.0',
        model: 'stub-model',
        reasoningEffort: 'medium',
      },
      startedAt: '2026-12-05T00:00:00.000Z',
      finishedAt: '2026-12-05T00:01:00.000Z',
      promptRoute: { result: 'passed' },
      coverage: { result: 'passed' },
      circuitOpen: false,
      results: [
        {
          scenarioId: 'memory:alpha:0',
          outcome: 'passed',
          termination: 'completed',
          attempts: 1,
          transportFailures: 0,
        },
      ],
      artifacts: [],
      result: 'passed',
    } as unknown as HostSuiteSummary;
    mkdirSync(trialOptions.outputDir, { recursive: true });
    writeFileSync(
      join(trialOptions.outputDir, 'suite-summary.json'),
      `${JSON.stringify(summary, null, 2)}\n`,
    );
    return summary;
  });
  assert.equal(report.result, 'passed');
  assert.equal(report.trialSuites.length, 2);
  assert.equal(report.statistics?.cases[0]?.allTrialsPassed, true);
  assert.equal(existsSync(join(options.outputDir, 'suite-summary.json')), false);
  rmSync(root, { recursive: true, force: true });
}

coverPullRequest();
coverCoverageAndSuite();
coverTrialStatistics();
coverNoModeTestXxd();
coverSemanticReview();
coverMemoryState();
coverMemoryContract();
coverMemoryFixtures();
coverMemoryReport();
coverToolCatalog();
await coverCodexSupport();
await coverTrialRunner();
