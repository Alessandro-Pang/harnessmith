import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { HostAdapter, HostAdapterContext } from '../../adapters/host-adapter.js';
import { hostAdapterCaseSupport } from '../../adapters/registry.js';
import { runPromptRouteBenchmark } from '../../benchmarks/prompt-route/prompt-route-benchmark-lib.js';
import { evaluateCoverage } from '../../contracts/eval-coverage.js';
import type { HostEvalAttemptResult } from '../../planning/eval-runner.js';
import {
  attemptDirectory,
  bindCaseEvidence,
  collectSuiteArtifacts,
  type SuiteAttemptResult,
} from '../evidence/eval-suite-evidence.js';
import {
  type EvaluationCase,
  evaluationContractDigest,
  evaluationRegistry,
  hostAdapterDigest,
} from '../registry/eval-suite-registry.js';
import { persistSuiteJudgeEvidence } from '../scoring/eval-suite-judge-artifacts.js';
import { type HostSuiteOptions, requireSuiteCandidate } from './eval-suite-options.js';
import {
  runEvaluationSuite,
  type SuiteStatus,
  summarizeSuiteResults,
} from './eval-suite-scheduler.js';
import type { HostSuiteSummary } from './host-suite-summary.js';

export type { HostSuiteSummary } from './host-suite-summary.js';

function classifySuiteResult(input: {
  unchanged: boolean;
  promptRoutePassed: boolean;
  outcome: SuiteStatus;
  coveragePassed: boolean;
}): 'passed' | 'failed' | 'inconclusive' {
  if (!input.unchanged || !input.promptRoutePassed || input.outcome === 'failed') return 'failed';
  if (!input.coveragePassed || input.outcome !== 'passed') return 'inconclusive';
  return 'passed';
}

type AttemptContext = {
  adapter: HostAdapter;
  options: HostSuiteOptions;
  context: HostAdapterContext;
  byId: ReadonlyMap<string, EvaluationCase>;
  supported: (entry: EvaluationCase) => boolean;
  selection: 'full' | 'core';
};

async function executeHostAttempt(
  scope: AttemptContext,
  attempt: Parameters<HostAdapter['execute']>[1],
): Promise<SuiteAttemptResult> {
  const entry = scope.byId.get(attempt.scenarioId);
  if (!entry) throw new Error(`Unknown evaluation case ${attempt.scenarioId}`);
  if (!scope.supported(entry)) {
    // Suite-owned classification: the adapter never runs and can never turn an
    // unsupported case into a passing or behavior-failed cell.
    const directory = attemptDirectory(scope.options.outputDir, entry, attempt.attempt);
    mkdirSync(directory, { recursive: true });
    writeFileSync(
      join(directory, 'unsupported.json'),
      `${JSON.stringify(
        {
          scenarioId: entry.id,
          adapter: scope.adapter.id,
          selection: scope.selection,
          reason: 'case is outside the declared executable subset; no host execution attempted',
        },
        null,
        2,
      )}\n`,
      { flag: 'wx' },
    );
    return { outcome: 'evaluator-inconclusive', termination: 'unsupported' };
  }
  const raw = await scope.adapter.execute(entry, attempt, scope.context);
  // Keep only the attempt classification: an adapter can never smuggle evidence
  // references or extra fields into the suite record.
  return { outcome: raw.outcome, termination: raw.termination } as HostEvalAttemptResult;
}

type SuiteCompletion = AttemptContext & {
  entries: EvaluationCase[];
  contractSha256: string;
  adapterSha256: string;
  startedAt: string;
  promptRoute: ReturnType<typeof runPromptRouteBenchmark>;
  matrix: Awaited<ReturnType<typeof runEvaluationSuite>>;
};

function completeHostSuite(scope: SuiteCompletion): HostSuiteSummary {
  const {
    adapter,
    options,
    context,
    entries,
    contractSha256,
    adapterSha256,
    startedAt,
    promptRoute,
    matrix,
    supported,
    selection,
  } = scope;
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const results = matrix.results.map((result) => {
    const entry = byId.get(result.scenarioId);
    if (!entry) throw new Error('Scheduler returned an unknown case');
    if (!supported(entry)) {
      // Suite-owned classification consumes no host attempt: the scheduler
      // counts the classification callback, but the adapter never ran, so the
      // summary reports zero attempts and can never carry an evidence reference.
      return { ...result, attempts: 0, transportFailures: 0 };
    }
    return bindCaseEvidence(
      options.outputDir,
      entry,
      result,
      options.expectedPackageSha256,
      options.model,
      adapter.id,
    );
  });
  const coverage = evaluateCoverage(results, entries);
  writeFileSync(
    join(options.outputDir, 'coverage-report.json'),
    JSON.stringify(coverage, null, 2),
    { flag: 'wx' },
  );
  const requiredIds = entries.map((entry) => entry.id);
  const outcome = summarizeSuiteResults(requiredIds, results);
  const unchanged =
    evaluationContractDigest() === contractSha256 &&
    hostAdapterDigest(adapter.id) === adapterSha256;
  const result = classifySuiteResult({
    unchanged,
    promptRoutePassed: promptRoute.result === 'passed',
    outcome,
    coveragePassed: coverage.result === 'passed',
  });
  const judgeEvidence = persistSuiteJudgeEvidence(options.outputDir, results);
  return {
    schemaVersion: 3,
    recordType: 'host-evaluation-suite',
    candidateSha256: options.expectedPackageSha256,
    contractSha256,
    adapterSha256,
    host: {
      adapter: adapter.id,
      version: context.hostVersion,
      model: options.model,
      reasoningEffort: adapter.reasoningEffort,
    },
    startedAt,
    finishedAt: new Date().toISOString(),
    promptRoute,
    coverage,
    circuitOpen: matrix.circuitOpen,
    results,
    ...(judgeEvidence ? { judgeEvidence } : {}),
    artifacts: collectSuiteArtifacts(options.outputDir),
    result,
    selection: {
      mode: selection,
      supportedCaseIds: entries.filter(supported).map((entry) => entry.id),
      unsupportedCaseIds: entries.filter((entry) => !supported(entry)).map((entry) => entry.id),
    },
  };
}

/**
 * Host-neutral unified suite. The HostAdapter only transports attempt
 * classifications; evidence rebind, coverage, summary, and the fail-closed
 * result stay independent of any adapter.
 */
export async function executeHostSuite(
  adapter: HostAdapter,
  options: HostSuiteOptions,
): Promise<HostSuiteSummary> {
  requireSuiteCandidate(options);
  const support = hostAdapterCaseSupport(adapter.id);
  const selection = options.selection ?? 'full';
  if (selection === 'core' && support.mode === 'full') {
    throw new Error(
      `Host adapter ${adapter.id} declares no core subset; --selection core is unavailable`,
    );
  }
  const supported = (entry: EvaluationCase): boolean =>
    support.mode === 'core' ? support.supports(entry) : (support.supports?.(entry) ?? true);
  const probe = await adapter.probe();
  if (!probe.available)
    throw new Error(`Host adapter ${adapter.id} is unavailable: ${probe.reason}`);
  const context = { ...options, hostVersion: probe.version };
  await adapter.prepare?.(context);
  try {
    const entries = evaluationRegistry();
    const contractSha256 = evaluationContractDigest();
    const adapterSha256 = hostAdapterDigest(adapter.id);
    const startedAt = new Date().toISOString();
    mkdirSync(options.outputDir, { recursive: false });
    const promptRoute = runPromptRouteBenchmark();
    writeFileSync(
      join(options.outputDir, 'prompt-route.json'),
      JSON.stringify(promptRoute, null, 2),
      { flag: 'wx' },
    );
    const byId = new Map(entries.map((entry) => [entry.id, entry]));
    const requiredIds = entries.map((entry) => entry.id);
    const matrix = await runEvaluationSuite({
      ...options,
      requiredIds,
      scenarioIds: requiredIds,
      execute: (attempt) =>
        executeHostAttempt({ adapter, options, context, byId, supported, selection }, attempt),
    });
    const summary = completeHostSuite({
      adapter,
      options,
      context,
      byId,
      supported,
      selection,
      entries,
      contractSha256,
      adapterSha256,
      startedAt,
      promptRoute,
      matrix,
    });
    writeFileSync(
      join(options.outputDir, 'suite-summary.json'),
      `${JSON.stringify(summary, null, 2)}\n`,
      { encoding: 'utf8', flag: 'wx' },
    );
    return summary;
  } finally {
    await adapter.dispose?.();
  }
}
