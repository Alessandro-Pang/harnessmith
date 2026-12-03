import { execa } from 'execa';
import type { HostEvalAttempt, HostEvalAttemptResult } from '../planning/eval-runner.js';
import { repositoryRoot } from '../records/eval-fingerprint.js';

interface EvaluatorProcessOptions {
  entry: string;
  args: string[];
  outputDir: string;
  attempt: HostEvalAttempt;
  packageArtifact: string;
  model: string;
  hostVersion: string;
  scenarioBudgetMs: number;
  matrixBudgetMs: number;
  maxOutputBytes: number;
  expectedPackageSha256?: string;
  deadlineMs?: number;
}

export function executeEvaluatorProcess(options: EvaluatorProcessOptions) {
  return execa(process.execPath, ['--import', 'tsx', options.entry, ...options.args], {
    cwd: repositoryRoot,
    env: {
      ...process.env,
      HARNESS_RELEASE_ARTIFACT: options.packageArtifact,
      HARNESS_EVAL_MODEL: options.model,
      HARNESS_EVAL_HOST_VERSION: options.hostVersion,
      HARNESS_EVAL_OUTPUT_DIR: options.outputDir,
      HARNESS_EVAL_ATTEMPT: String(options.attempt.attempt),
      HARNESS_EVAL_MAX_ATTEMPTS: String(options.attempt.maxAttempts),
      HARNESS_EVAL_SCENARIO_BUDGET_MS: String(options.scenarioBudgetMs),
      HARNESS_EVAL_MATRIX_BUDGET_MS: String(options.matrixBudgetMs),
      HARNESS_EVAL_MAX_OUTPUT_BYTES: String(options.maxOutputBytes),
      ...(options.expectedPackageSha256 === undefined
        ? {}
        : { HARNESS_EXPECTED_PACKAGE_SHA256: options.expectedPackageSha256 }),
      ...(options.deadlineMs === undefined
        ? {}
        : { HARNESS_EVAL_DEADLINE_MS: String(options.deadlineMs) }),
    },
    cancelSignal: options.attempt.signal,
    forceKillAfterDelay: 1000,
    killDescendants: true,
    maxBuffer: options.maxOutputBytes,
    reject: false,
  });
}

/** Minimal result surface of one disposable evaluator process (execa, reject:false). */
export type EvaluatorProcessResult = {
  isCanceled: boolean;
  exitCode?: number | undefined;
  stdout: string;
  isMaxBuffer?: boolean;
};

/**
 * Host-neutral classification of one disposable evaluator process result against
 * its expected case identity: cancellation stays infra-inconclusive, a nonzero
 * exit or a disagreeing/missing final summary stays evaluator-failed, and only an
 * exact matching summary may transport a completed/inconclusive outcome. Shared
 * by the suite dispatcher contract and any adapter binding a disposable entry.
 */
export function classifyEvaluatorProcessResult(
  result: EvaluatorProcessResult,
  expected: { scenarioId: string; variant?: number },
): HostEvalAttemptResult {
  if (result.isCanceled) return { outcome: 'infra-inconclusive', termination: 'transport-failure' };
  if (result.exitCode !== 0)
    return { outcome: 'evaluator-failed', termination: 'evaluator-failure' };
  try {
    const summary = JSON.parse(result.stdout.trim().split(/\r?\n/u).at(-1) ?? '{}') as {
      scenarioId?: string;
      variant?: number;
      outcome?: string;
      termination?: string;
    };
    if (
      summary.scenarioId !== expected.scenarioId ||
      (expected.variant !== undefined && summary.variant !== expected.variant)
    ) {
      return { outcome: 'evaluator-failed', termination: 'evaluator-failure' };
    }
    if (summary.outcome === 'passed' || summary.outcome === 'behavior-failed') {
      return { outcome: summary.outcome, termination: 'completed' };
    }
    if (summary.outcome === 'infra-inconclusive') {
      return { outcome: 'infra-inconclusive', termination: 'transport-failure' };
    }
    if (summary.outcome === 'evaluator-inconclusive') {
      return {
        outcome: 'evaluator-inconclusive',
        termination:
          summary.termination === 'evidence-inconclusive'
            ? 'evidence-inconclusive'
            : 'semantic-review-required',
      };
    }
    return { outcome: 'evaluator-failed', termination: 'evaluator-failure' };
  } catch {
    return { outcome: 'evaluator-failed', termination: 'evaluator-failure' };
  }
}
