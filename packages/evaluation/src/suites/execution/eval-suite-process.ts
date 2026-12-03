import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { HostEvalAttempt, HostEvalAttemptResult } from '../../planning/eval-runner.js';
import {
  classifyEvaluatorProcessResult,
  executeEvaluatorProcess,
} from '../../runner/evaluator-process.js';
import { createScenarioExecutor } from '../../runner/scenario-process.js';
import { attemptDirectory } from '../evidence/eval-suite-evidence.js';
import type { EvaluationCase } from '../registry/eval-suite-registry.js';
import type { HostSuiteOptions } from './eval-suite-options.js';

/**
 * Host-specific disposable evaluator entries, injected by the adapter binding.
 * The shared dispatcher never hardcodes one host's scenario processes.
 */
export type SuiteCaseEntries = Readonly<Record<EvaluationCase['family'], string>>;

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
  if (!result.isCanceled && result.exitCode !== 0) {
    // This file is diagnostic only; it can never satisfy a passing record requirement.
    writeFileSync(
      join(outputDir, 'process-error.json'),
      JSON.stringify({ exitCode: result.exitCode, outputLimit: result.isMaxBuffer === true }),
      { flag: 'wx' },
    );
  }
  return classifyEvaluatorProcessResult(result, {
    scenarioId: entry.sourceId,
    ...(entry.family === 'memory' ? { variant: entry.promptVariant ?? 0 } : {}),
  });
}
