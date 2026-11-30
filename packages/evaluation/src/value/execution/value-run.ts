import { mkdirSync, writeFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { execaSync } from 'execa';
import { runHostEvalScenarios } from '../../planning/eval-runner.js';
import { loadValueContract, type ValueContract } from '../contract/value-contract.js';
import { emptyCost } from '../reporting/value-cost.js';
import { notMeasuredOutcome, outcomeFromRunner } from '../reporting/value-outcomes.js';
import { buildValueReport, type ValueReport } from '../reporting/value-report.js';
import { resolveValueRunBindings, type ValueRunBindings, valueArmBinding } from './value-arms.js';
import { createValueTrialExecutor, type ValueExecutorOptions } from './value-executor.js';
import { probeValueHost, type ValueHostProbe } from './value-host.js';
import { planValueTrials, type ValueTrialPlan } from './value-plan.js';
import {
  buildTrialRecordBase,
  readTrialRecords,
  type ValueTrialRecord,
  writeTrialRecord,
} from './value-record.js';

export interface ValueRunOptions {
  baselineArtifact: string;
  baselineSha256: string;
  candidateArtifact: string;
  candidateSha256: string;
  model: string;
  outputDir: string;
  concurrency?: number;
  probe?: () => Promise<ValueHostProbe>;
  executorOverrides?: Pick<ValueExecutorOptions, 'runProcess' | 'prepare' | 'now'>;
}

export interface ValueReportOptions {
  baselineArtifact: string;
  baselineSha256: string;
  candidateArtifact: string;
  candidateSha256: string;
  model: string;
  runsDir: string;
}

function notMeasuredRecord(input: {
  plan: ValueTrialPlan;
  contract: ValueContract;
  bindings: ValueRunBindings;
  model: string;
  reason: 'transport-unavailable' | 'host-auth-missing';
}): ValueTrialRecord {
  const verdict = notMeasuredOutcome(input.reason);
  const timestamp = new Date().toISOString();
  return {
    ...buildTrialRecordBase({
      plan: input.plan,
      contract: input.contract,
      bindings: input.bindings,
      armBinding: valueArmBinding(input.plan.armId, input.bindings),
      hostId: 'codex',
      hostVersion: 'not-measured',
      modelId: input.model,
      modelVersion: 'not-measured',
    }),
    evaluatedAt: timestamp,
    startedAt: timestamp,
    finishedAt: timestamp,
    outcome: verdict.outcome,
    reasonCode: verdict.reasonCode,
    termination: 'not-attempted',
    attempts: 0,
    transportFailures: 0,
    cost: emptyCost(),
    checks: [],
    judge: null,
    evidence: { finalResponseSha256: null, transcriptSha256: null },
    notes: 'Real Codex Host or credentials unavailable; no behavior was measured.',
  };
}

function writeReport(outputDir: string, report: ValueReport): void {
  writeFileSync(`${outputDir}/value-report.json`, `${JSON.stringify(report, null, 2)}\n`, {
    flag: 'wx',
  });
}

/** Capture the worktree HEAD so the report can be bound to one exact release candidate/commit. */
function captureHead(): string | null {
  try {
    const result = execaSync('git', ['rev-parse', '--verify', 'HEAD'], { reject: false });
    const head = result.stdout?.trim() ?? '';
    return result.exitCode === 0 && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(head) ? head : null;
  } catch {
    return null;
  }
}

function buildReportFromDisk(input: {
  contract: ValueContract;
  bindings: ValueRunBindings;
  plans: ValueTrialPlan[];
  dir: string;
  hostVersion?: string;
  model: string;
  head?: string | null;
}): ValueReport {
  const records = readTrialRecords(input.dir);
  return buildValueReport({
    contract: input.contract,
    bindings: input.bindings,
    plans: input.plans,
    records,
    hostId: records[0]?.hostId ?? 'codex',
    hostVersion: input.hostVersion ?? records[0]?.hostVersion ?? 'not-measured',
    modelId: input.model,
    generatedAt: new Date().toISOString(),
    head: input.head ?? null,
  });
}

/** Execute the four-arm value contrast; without a real Host every trial stays not-measured. */
export async function executeValueRun(
  options: ValueRunOptions,
): Promise<{ report: ValueReport; hostAvailable: boolean }> {
  if (!isAbsolute(options.outputDir)) throw new Error('Value output directory must be absolute');
  const contract = loadValueContract();
  const plans = planValueTrials(contract.corpus);
  const bindings = resolveValueRunBindings(options);
  mkdirSync(options.outputDir, { recursive: false });
  const probe = await (options.probe ?? (() => probeValueHost()))();
  const hostVersion = probe.available ? probe.hostVersion : 'not-measured';
  if (!probe.available) {
    for (const plan of plans) {
      writeTrialRecord(
        options.outputDir,
        notMeasuredRecord({ plan, contract, bindings, model: options.model, reason: probe.reason }),
      );
    }
    const report = buildReportFromDisk({
      contract,
      bindings,
      plans,
      dir: options.outputDir,
      hostVersion,
      model: options.model,
      head: captureHead(),
    });
    writeReport(options.outputDir, report);
    return { report, hostAvailable: false };
  }
  const scenarioBudgetMs = Math.min(
    ...contract.corpus.cells.map((cell) => cell.budget.maxWallClockMs),
  );
  const matrix = await runHostEvalScenarios({
    scenarioIds: plans.map((plan) => plan.trialId),
    concurrency: options.concurrency ?? 2,
    scenarioBudgetMs,
    matrixBudgetMs: contract.corpus.budgetPolicy.suiteBudgetMs,
    execute: createValueTrialExecutor({
      contract,
      bindings,
      plans,
      hostVersion,
      model: options.model,
      outputDir: options.outputDir,
      ...options.executorOverrides,
    }),
  });
  const recorded = new Set(
    readTrialRecords(options.outputDir).map((record) => `${record.armId}/${record.cellId}`),
  );
  for (const result of matrix.results) {
    const plan = plans.find((item) => item.trialId === result.scenarioId);
    if (!plan || recorded.has(plan.trialId)) continue;
    const verdict = outcomeFromRunner(result.outcome, result.termination);
    writeTrialRecord(options.outputDir, {
      ...notMeasuredRecord({
        plan,
        contract,
        bindings,
        model: options.model,
        reason: 'transport-unavailable',
      }),
      outcome: verdict.outcome,
      reasonCode: verdict.reasonCode,
      termination: result.termination,
      attempts: result.attempts,
      transportFailures: result.transportFailures,
    });
  }
  const report = buildReportFromDisk({
    contract,
    bindings,
    plans,
    dir: options.outputDir,
    hostVersion,
    model: options.model,
    head: captureHead(),
  });
  writeReport(options.outputDir, report);
  return { report, hostAvailable: true };
}

/** Rebuild the comparison report from saved trial records under the current contract digests. */
export function executeValueReport(options: ValueReportOptions): ValueReport {
  if (!isAbsolute(options.runsDir)) throw new Error('Value runs directory must be absolute');
  const contract = loadValueContract();
  const plans = planValueTrials(contract.corpus);
  const bindings = resolveValueRunBindings(options);
  return buildReportFromDisk({
    contract,
    bindings,
    plans,
    dir: options.runsDir,
    model: options.model,
    head: captureHead(),
  });
}
