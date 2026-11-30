import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { resolveHostAdapter } from '../adapters/registry.js';
import { runPromptRouteBenchmark } from '../benchmarks/prompt-route/prompt-route-benchmark-lib.js';
import type { PromptRouteBenchmarkReport } from '../benchmarks/prompt-route/prompt-route-benchmark-types.js';
import { requiredEvaluationAdapters } from '../records/eval-fingerprint.js';
import type { HostSuiteSummary } from '../suites/cli/eval-host-suite.js';
import {
  bindCaseEvidence,
  collectSuiteArtifacts,
  readSuiteArtifact,
} from '../suites/evidence/eval-suite-evidence.js';
import { summarizeSuiteResults } from '../suites/execution/eval-suite-scheduler.js';
import {
  evaluationContractDigest,
  evaluationRegistry,
  hostAdapterDigest,
} from '../suites/registry/eval-suite-registry.js';
import { evaluateCoverage } from './eval-coverage.js';
import { verifySuiteJudgeEvidence } from './eval-suite-judge.js';

/**
 * Re-run the deterministic prompt-route benchmark and require the fresh report,
 * the suite-embedded report, and the persisted `prompt-route.json` to be deeply
 * identical. Trusting only `summary.promptRoute.result` would let a forged or
 * drifted digest pass; any tampered corpus/input/rules/candidate digest breaks
 * deep equality with the freshly computed report and fails closed.
 */
export function verifySuitePromptRouteEvidence(
  directory: string,
  promptRoute: PromptRouteBenchmarkReport,
): PromptRouteBenchmarkReport {
  const current = runPromptRouteBenchmark();
  const persisted = JSON.parse(
    readSuiteArtifact(directory, 'prompt-route.json').toString('utf8'),
  ) as PromptRouteBenchmarkReport;
  if (!isDeepStrictEqual(current, promptRoute) || !isDeepStrictEqual(current, persisted))
    throw new Error(
      'Suite prompt-route benchmark does not match the current evaluator and persisted evidence',
    );
  return current;
}

export function verifySuiteEvidence(options: {
  directory: string;
  candidateSha256: string;
  maxAgeDays: number;
}): HostSuiteSummary {
  if (!existsSync(join(options.directory, 'suite-summary.json')))
    throw new Error(
      'A complete unified evaluation suite record is required; standalone behavior records cannot satisfy the release gate',
    );
  const summary = JSON.parse(
    readSuiteArtifact(options.directory, 'suite-summary.json').toString('utf8'),
  ) as HostSuiteSummary;
  if (summary.schemaVersion !== 3 || summary.recordType !== 'host-evaluation-suite')
    throw new Error('A complete unified evaluation suite record is required');
  if (
    summary.candidateSha256 !== options.candidateSha256 ||
    summary.contractSha256 !== evaluationContractDigest()
  )
    throw new Error('Suite candidate or evaluator contract has changed');
  const start = Date.parse(summary.startedAt),
    finish = Date.parse(summary.finishedAt);
  if (
    !Number.isFinite(start) ||
    !Number.isFinite(finish) ||
    start > finish ||
    finish > Date.now() ||
    finish < Date.now() - options.maxAgeDays * 86400000
  )
    throw new Error('Suite timestamps are invalid or stale');
  const adapterId = summary.host?.adapter;
  if (
    typeof adapterId !== 'string' ||
    !(requiredEvaluationAdapters as readonly string[]).includes(adapterId) ||
    !summary.host.version ||
    !summary.host.model
  )
    throw new Error('Suite Host/model/effort identity is incomplete');
  const adapter = resolveHostAdapter(adapterId);
  if (summary.host.reasoningEffort !== adapter.reasoningEffort)
    throw new Error('Suite Host/model/effort identity is incomplete');
  if (summary.adapterSha256 !== hostAdapterDigest(adapterId))
    throw new Error('Suite candidate or evaluator contract has changed');
  const entries = evaluationRegistry();
  const requiredIds = entries.map((entry) => entry.id);
  if (
    !Array.isArray(summary.results) ||
    summarizeSuiteResults(requiredIds, summary.results) !== 'passed'
  )
    throw new Error('Unified suite contains missing or non-passing cases');
  if (
    summary.result !== 'passed' ||
    summary.circuitOpen ||
    summary.promptRoute?.result !== 'passed'
  )
    throw new Error('Unified suite is not passing');
  verifySuitePromptRouteEvidence(options.directory, summary.promptRoute);
  const artifacts = collectSuiteArtifacts(options.directory);
  if (!isDeepStrictEqual(artifacts, summary.artifacts))
    throw new Error('Suite artifacts are missing, changed, or unregistered');
  const rebound = summary.results.map((result) => {
    const entry = entries.find((entry) => entry.id === result.scenarioId);
    if (!entry) throw new Error('Unknown suite case');
    return bindCaseEvidence(
      options.directory,
      entry,
      result,
      options.candidateSha256,
      summary.host.model,
      adapterId,
    );
  });
  if (
    !isDeepStrictEqual(rebound, summary.results) ||
    summarizeSuiteResults(requiredIds, rebound) !== 'passed'
  )
    throw new Error('Suite record references or assertions are invalid');
  verifySuiteJudgeEvidence(summary, options.directory);
  const coverage = evaluateCoverage(rebound, entries);
  if (coverage.result !== 'passed' || !isDeepStrictEqual(coverage, summary.coverage))
    throw new Error('Suite coverage is incomplete or disagrees with actual records');
  return summary;
}
