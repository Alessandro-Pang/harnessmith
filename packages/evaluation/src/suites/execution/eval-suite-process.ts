import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { HostEvalAttempt, HostEvalAttemptResult } from '../../planning/eval-runner.js';
import { executeEvaluatorProcess } from '../../runner/evaluator-process.js';
import { createScenarioExecutor } from '../../runner/scenario-process.js';
import { attemptDirectory } from '../evidence/eval-suite-evidence.js';
import type { EvaluationCase } from '../registry/eval-suite-registry.js';
import type { HostSuiteOptions } from './eval-suite-options.js';

/**
 * Host-specific disposable evaluator entries, injected by the adapter binding.
 * The shared dispatcher never hardcodes one host's scenario processes.
 */
export type SuiteCaseEntries = Readonly<Record<EvaluationCase['family'], string>>;

function classifiedOutcome(outcome: unknown): HostEvalAttemptResult {
  if (outcome === 'passed' || outcome === 'behavior-failed')
    return { outcome, termination: 'completed' };
  if (outcome === 'infra-inconclusive') return { outcome, termination: 'transport-failure' };
  if (outcome === 'evaluator-inconclusive')
    return { outcome, termination: 'semantic-review-required' };
  return { outcome: 'evaluator-failed', termination: 'evaluator-failure' };
}

export async function executeSuiteCase(
  options: HostSuiteOptions & { hostVersion: string },
  entry: EvaluationCase,
  attempt: HostEvalAttempt,
  entries: SuiteCaseEntries,
): Promise<HostEvalAttemptResult> {
  const outputDir = attemptDirectory(options.outputDir, entry, attempt.attempt);
  mkdirSync(outputDir, { recursive: true });
  if (entry.family === 'behavior')
    return createScenarioExecutor({ ...options, outputDir, scenarioEntry: entries.behavior })({
      ...attempt,
      scenarioId: entry.sourceId,
    });
  const scenarioEntry = entries[entry.family];
  const result = await executeEvaluatorProcess({
    entry: scenarioEntry,
    args: [entry.sourceId, String(entry.promptVariant ?? 0)],
    outputDir,
    attempt,
    packageArtifact: options.packageArtifact,
    model: options.model,
    hostVersion: options.hostVersion,
    scenarioBudgetMs: options.scenarioBudgetMs,
    matrixBudgetMs: options.matrixBudgetMs,
    maxOutputBytes: options.maxOutputBytes,
    expectedPackageSha256: options.expectedPackageSha256,
    deadlineMs: attempt.deadlineMs,
  });
  if (result.isCanceled) return { outcome: 'infra-inconclusive', termination: 'transport-failure' };
  if (result.exitCode !== 0) {
    // This file is diagnostic only; it can never satisfy a passing record requirement.
    writeFileSync(
      join(outputDir, 'process-error.json'),
      JSON.stringify({ exitCode: result.exitCode, outputLimit: result.isMaxBuffer === true }),
      { flag: 'wx' },
    );
    return { outcome: 'evaluator-failed', termination: 'evaluator-failure' };
  }
  try {
    const summary = JSON.parse(result.stdout.trim().split(/\r?\n/u).at(-1) ?? '{}') as {
      scenarioId?: string;
      variant?: number;
      outcome?: string;
    };
    if (
      summary.scenarioId !== entry.sourceId ||
      (entry.family === 'memory' && summary.variant !== entry.promptVariant)
    )
      return classifiedOutcome(null);
    return classifiedOutcome(summary.outcome);
  } catch {
    return classifiedOutcome(null);
  }
}
