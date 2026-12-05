import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { HostAdapter } from '../../adapters/host-adapter.js';
import {
  aggregateTrialStatistics,
  type TrialCaseObservation,
  type TrialStatistics,
} from '../../reporting/eval-trial-statistics.js';
import { toPosixPath } from '../../support/portable-path.js';
import { type HostSuiteOptions, requireSuiteCandidate } from './eval-suite-options.js';
import { executeHostSuite, type HostSuiteSummary } from './host-suite-executor.js';

/** Injectable canonical executor; trials never reimplement scheduling, evidence, or the gate. */
export type HostSuiteTrialExecutor = (
  adapter: HostAdapter,
  options: HostSuiteOptions,
) => Promise<HostSuiteSummary>;

type TrialSuiteReference = {
  trial: number;
  outputDir: string;
  suiteSummaryRef: string;
  suiteSummarySha256: string;
  result: HostSuiteSummary['result'];
};

/** Advisory repeated-trial report; it is not release evidence and cannot satisfy eval:gate. */
export type HostSuiteTrialReport = {
  schemaVersion: 1;
  recordType: 'host-evaluation-trial-report';
  advisory: true;
  releaseGate: false;
  candidateSha256: string;
  contractSha256: string | null;
  adapterSha256: string | null;
  host: { adapter: string; model: string; reasoningEffort: string };
  trials: number;
  startedAt: string;
  finishedAt: string;
  trialSuites: TrialSuiteReference[];
  statistics: TrialStatistics | null;
  result: 'passed' | 'failed';
  error?: string;
  /** Tokens and cost stay not-measured; the trial layer adds no telemetry. */
  measurement: { tokens: 'not-measured'; cost: 'not-measured' };
};

function trialFamily(scenarioId: string): string {
  const family = scenarioId.split(':')[0];
  if (family !== 'behavior' && family !== 'memory' && family !== 'reasoning') {
    throw new Error(`Unknown trial case family: ${scenarioId}`);
  }
  return family;
}

type TrialIdentity = { contractSha256: string; adapterSha256: string; caseIds: string[] };

function verifyTrialSummary(
  summary: HostSuiteSummary,
  adapter: HostAdapter,
  options: HostSuiteOptions,
  previous: TrialIdentity | null,
): TrialIdentity {
  if (summary.candidateSha256 !== options.expectedPackageSha256) {
    throw new Error('Trial suite candidate digest does not match the authorized candidate');
  }
  if (summary.host.adapter !== adapter.id || summary.host.model !== options.model) {
    throw new Error('Trial suite host adapter or model does not match the requested identity');
  }
  const caseIds = summary.results.map((result) => result.scenarioId);
  if (new Set(caseIds).size !== caseIds.length) {
    throw new Error('Trial suite contains duplicate cases');
  }
  const sorted = [...caseIds].sort();
  if (previous) {
    if (
      summary.contractSha256 !== previous.contractSha256 ||
      summary.adapterSha256 !== previous.adapterSha256
    ) {
      throw new Error('Trial contract or adapter digest drifted between trials');
    }
    if (JSON.stringify(sorted) !== JSON.stringify(previous.caseIds)) {
      throw new Error('Trial suites cover a different case set');
    }
  }
  return {
    contractSha256: summary.contractSha256,
    adapterSha256: summary.adapterSha256,
    caseIds: sorted,
  };
}

function referenceTrialSuite(
  root: string,
  trial: number,
  summary: HostSuiteSummary,
): TrialSuiteReference {
  const outputDir = `trial-${trial}`;
  const bytes = readFileSync(join(root, outputDir, 'suite-summary.json'));
  const persisted = JSON.parse(bytes.toString('utf8')) as HostSuiteSummary;
  if (
    persisted.recordType !== 'host-evaluation-suite' ||
    persisted.result !== summary.result ||
    persisted.candidateSha256 !== summary.candidateSha256
  ) {
    throw new Error('Persisted trial suite summary disagrees with the executor result');
  }
  return {
    trial,
    outputDir,
    suiteSummaryRef: toPosixPath(`${outputDir}/suite-summary.json`),
    suiteSummarySha256: createHash('sha256').update(bytes).digest('hex'),
    result: summary.result,
  };
}

/**
 * Advisory repeated-trial layer. Each trial is one complete, independent
 * `executeHostSuite` run (fresh fixtures, same candidate/model/options, its own
 * scenario and matrix budgets) inside `trial-N/`; the root receives only
 * `trial-report.json`, never a canonical `suite-summary.json`. Trials run
 * sequentially, so total wall-clock is roughly N times a single suite run.
 * A single run (trials=1) must keep using `executeHostSuite` directly.
 */
export async function runHostSuiteTrials(
  adapter: HostAdapter,
  options: HostSuiteOptions,
  trials: number,
  execute: HostSuiteTrialExecutor = executeHostSuite,
): Promise<HostSuiteTrialReport> {
  if (!Number.isSafeInteger(trials) || trials < 2 || trials > 10) {
    throw new Error(
      'Host Eval repeated trials must be an integer from 2 to 10; trials=1 uses executeHostSuite directly',
    );
  }
  requireSuiteCandidate(options);
  const startedAt = new Date().toISOString();
  mkdirSync(options.outputDir, { recursive: false });
  const base = {
    schemaVersion: 1 as const,
    recordType: 'host-evaluation-trial-report' as const,
    advisory: true as const,
    releaseGate: false as const,
    candidateSha256: options.expectedPackageSha256,
    host: { adapter: adapter.id, model: options.model, reasoningEffort: adapter.reasoningEffort },
    trials,
    startedAt,
    measurement: { tokens: 'not-measured' as const, cost: 'not-measured' as const },
  };
  const persist = (report: HostSuiteTrialReport): void => {
    writeFileSync(
      join(options.outputDir, 'trial-report.json'),
      `${JSON.stringify(report, null, 2)}\n`,
      { flag: 'wx' },
    );
  };
  const trialSuites: TrialSuiteReference[] = [];
  const observations: TrialCaseObservation[] = [];
  let identity: TrialIdentity | null = null;
  try {
    for (let trial = 1; trial <= trials; trial += 1) {
      const trialOptions = { ...options, outputDir: join(options.outputDir, `trial-${trial}`) };
      const summary = await execute(adapter, trialOptions);
      identity = verifyTrialSummary(summary, adapter, options, identity);
      trialSuites.push(referenceTrialSuite(options.outputDir, trial, summary));
      for (const result of summary.results) {
        observations.push({
          trial,
          scenarioId: result.scenarioId,
          family: trialFamily(result.scenarioId),
          outcome: result.outcome,
        });
      }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    try {
      persist({
        ...base,
        contractSha256: identity?.contractSha256 ?? null,
        adapterSha256: identity?.adapterSha256 ?? null,
        finishedAt: new Date().toISOString(),
        trialSuites,
        statistics: null,
        result: 'failed',
        error: message,
      });
    } catch {
      // Best-effort persistence; the original trial failure stays authoritative.
    }
    throw error;
  }
  const report: HostSuiteTrialReport = {
    ...base,
    contractSha256: identity?.contractSha256 ?? null,
    adapterSha256: identity?.adapterSha256 ?? null,
    finishedAt: new Date().toISOString(),
    trialSuites,
    statistics: aggregateTrialStatistics({ trials, observations }),
    result: trialSuites.every((reference) => reference.result === 'passed') ? 'passed' : 'failed',
  };
  persist(report);
  return report;
}
