import { existsSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { evaluationFingerprint } from '../../records/eval-fingerprint.js';

export type HostSuiteOptions = {
  packageArtifact: string;
  expectedPackageSha256: string;
  model: string;
  concurrency: number;
  scenarioBudgetMs: number;
  matrixBudgetMs: number;
  maxOutputBytes: number;
  outputDir: string;
  /**
   * Execution selection. `full` (default) keeps every registry case in the
   * suite; `core` requests the adapter-declared executable subset. Adapters
   * without a declared core subset reject `core` fail closed.
   */
  selection?: 'full' | 'core';
};

function boundedInteger(label: string, value: string, minimum: number, maximum: number): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < minimum || parsed > maximum) {
    throw new Error(`${label} must be an integer from ${minimum} to ${maximum}`);
  }
  return parsed;
}

function requiredOption(raw: Record<string, string>, key: keyof HostSuiteOptions): string {
  const value = raw[key];
  if (value === undefined) throw new Error(`${key} is required`);
  return value;
}

export function validateHostSuiteOptions(raw: Record<string, string>): HostSuiteOptions {
  const packageArtifact = requiredOption(raw, 'packageArtifact');
  const expectedPackageSha256 = requiredOption(raw, 'expectedPackageSha256');
  const model = requiredOption(raw, 'model');
  const outputDir = requiredOption(raw, 'outputDir');
  const concurrency = boundedInteger(
    'Host Eval concurrency',
    requiredOption(raw, 'concurrency'),
    1,
    3,
  );
  const scenarioBudgetMs = boundedInteger(
    'Host Eval scenario budget',
    requiredOption(raw, 'scenarioBudgetMs'),
    1,
    900_000,
  );
  const matrixBudgetMs = boundedInteger(
    'Host Eval matrix budget',
    requiredOption(raw, 'matrixBudgetMs'),
    scenarioBudgetMs,
    14_400_000,
  );
  const maxOutputBytes = boundedInteger(
    'Host process output limit',
    requiredOption(raw, 'maxOutputBytes'),
    1,
    1_048_576,
  );
  if (!/^[a-f0-9]{64}$/u.test(expectedPackageSha256)) {
    throw new Error('Expected package artifact SHA-256 must contain 64 lowercase hex characters');
  }
  if (!model.trim()) throw new Error('Host model must be non-empty');
  const selection = raw.selection ?? 'full';
  if (selection !== 'full' && selection !== 'core') {
    throw new Error('Host Eval selection must be full or core');
  }
  if (!isAbsolute(packageArtifact)) {
    throw new Error('Candidate package artifact path must be absolute');
  }
  if (!isAbsolute(outputDir)) throw new Error('Matrix output directory must be absolute');
  return {
    packageArtifact,
    expectedPackageSha256,
    model,
    concurrency,
    scenarioBudgetMs,
    matrixBudgetMs,
    maxOutputBytes,
    outputDir,
    selection,
  };
}

export function requireSuiteCandidate(options: HostSuiteOptions) {
  if (existsSync(options.outputDir)) {
    throw new Error('Matrix output directory must not already exist');
  }
  const fingerprint = evaluationFingerprint(options.packageArtifact);
  if (fingerprint.packageArtifactSha256 !== options.expectedPackageSha256) {
    throw new Error(
      `Candidate artifact SHA-256 mismatch: expected ${options.expectedPackageSha256}, received ${fingerprint.packageArtifactSha256}`,
    );
  }
  return fingerprint;
}

/**
 * Advisory repeated-trial count. `1` (default) keeps the single canonical
 * `executeHostSuite` path unchanged; N>1 runs N independent suites and writes
 * an advisory `trial-report.json`, never a root canonical summary.
 */
export function validateHostSuiteTrials(value: string | undefined): number {
  return boundedInteger('Host Eval trials', value ?? '1', 1, 10);
}
