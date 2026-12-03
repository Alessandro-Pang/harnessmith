/** Host-neutral process orchestration for one reasoning case in the unified suite. */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { caseFingerprint } from '../contracts/case-fingerprints.js';
import type {
  SemanticReviewCriterion,
  SemanticReviewEvidence,
  SemanticReviewResult,
} from '../judges/semantic-review.js';
import { evaluationFingerprint } from '../records/eval-fingerprint.js';
import { semanticJudgeModelParameters } from '../scoring/model/judge-binding.js';
import { verifyJudgeReleaseEvidence } from '../scoring/model/judge-release-verifier.js';
import type { JudgeOutcome } from '../scoring/model/semantic-judge.js';
import { validateHostSuiteOptions } from '../suites/execution/eval-suite-options.js';
import { executeReasoningScenario, type ReasoningHostRuntime } from './reasoning-run.js';
import { getReasoningScenario } from './reasoning-scenarios.js';
import type { ReasoningResult } from './reasoning-types.js';
import {
  reasoningExecutionTermination,
  resolveReasoningSemanticVerdict,
} from './reasoning-verdict.js';

type ReasoningJudgeRunner = (input: {
  criteria: SemanticReviewCriterion[];
  evidence: SemanticReviewEvidence[];
  workspace: string;
  model: string;
  signal: AbortSignal;
  outputFile: string;
}) => Promise<SemanticReviewResult>;

export type ReasoningProcessInput = {
  scenarioId: string;
  host: { adapter: string; reasoningEffort: string };
  runtime: ReasoningHostRuntime;
  runJudge: ReasoningJudgeRunner;
};

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is required`);
  return value;
}
function integer(name: string, fallback: string): string {
  const value = process.env[name]?.trim() || fallback;
  if (!/^\d+$/u.test(value)) throw new Error(`${name} must be a non-negative integer`);
  return value;
}
function sha256(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function judgeCalibration(model: string): { releaseBlocking: boolean; reason?: string } {
  const reportPath = process.env.KYRBIS_JUDGE_META_REPORT;
  if (!reportPath) return { releaseBlocking: false, reason: 'judge-calibration-report-missing' };
  try {
    const verdictsPath = process.env.KYRBIS_JUDGE_VERDICTS;
    const parsed = verdictsPath
      ? (JSON.parse(readFileSync(verdictsPath, 'utf8')) as {
          verdicts?: unknown;
          binding?: unknown;
        })
      : {};
    const verification = verifyJudgeReleaseEvidence({
      reportPath,
      ...(process.env.KYRBIS_JUDGE_SET ? { setPath: process.env.KYRBIS_JUDGE_SET } : {}),
      ...(process.env.KYRBIS_JUDGE_RUBRIC ? { rubricPath: process.env.KYRBIS_JUDGE_RUBRIC } : {}),
      expectedModel: model,
      expectedParameters: semanticJudgeModelParameters,
      verdicts: (parsed.verdicts as Record<string, JudgeOutcome> | undefined) ?? null,
      verdictBinding: parsed.binding ?? null,
    });
    return {
      releaseBlocking: verification.status === 'release-blocking',
      ...(verification.status === 'release-blocking'
        ? {}
        : { reason: verification.reasons.join('; ') }),
    };
  } catch (error) {
    return { releaseBlocking: false, reason: `judge-calibration-unavailable: ${String(error)}` };
  }
}

function writeReasoningRecord(input: {
  outputDir: string;
  scenarioId: string;
  expectedDigest: string;
  model: string;
  host: ReasoningProcessInput['host'];
  result: ReasoningResult;
}): void {
  const { outputDir, scenarioId, expectedDigest, model, host, result } = input;
  const semanticReviewPath = join(outputDir, 'semantic-review.json');
  const semanticReviewBytes = existsSync(semanticReviewPath)
    ? readFileSync(semanticReviewPath)
    : undefined;
  const record = {
    schemaVersion: 1,
    recordType: 'host-reasoning-case',
    scenarioId,
    attempt: Number(integer('HARNESS_EVAL_ATTEMPT', '1')),
    candidateSha256: expectedDigest,
    caseSha256: caseFingerprint(`reasoning:${scenarioId}`),
    host: {
      adapter: host.adapter,
      model,
      reasoningEffort: host.reasoningEffort,
      version: required('HARNESS_EVAL_HOST_VERSION'),
    },
    outcome: result.outcome,
    evidenceDigest: sha256(result.evidence),
    ...(semanticReviewBytes
      ? {
          semanticReviewSha256: createHash('sha256').update(semanticReviewBytes).digest('hex'),
        }
      : {}),
    result,
  };
  mkdirSync(outputDir, { recursive: true });
  writeFileSync(join(outputDir, 'result.json'), `${JSON.stringify(record, null, 2)}\n`, {
    flag: 'w',
  });
}

export async function runReasoningProcess(input: ReasoningProcessInput): Promise<void> {
  const { scenarioId, host, runtime, runJudge } = input;
  if (!scenarioId) throw new Error('usage: reasoning-process <scenario-id>');
  const outputDir = required('HARNESS_EVAL_OUTPUT_DIR');
  const candidate = required('HARNESS_RELEASE_ARTIFACT');
  if (!isAbsolute(candidate) || !isAbsolute(outputDir))
    throw new Error('candidate and output directory must be absolute');
  if (!existsSync(candidate)) throw new Error('candidate artifact does not exist');
  const fingerprint = evaluationFingerprint(candidate);
  const expectedDigest = required('HARNESS_EXPECTED_PACKAGE_SHA256');
  if (fingerprint.packageArtifactSha256 !== expectedDigest)
    throw new Error('candidate artifact digest mismatch');
  const deadlineMs = Number(
    integer('HARNESS_EVAL_DEADLINE_MS', required('HARNESS_EVAL_DEADLINE_MS')),
  );
  const scenarioBudgetMs = Number(integer('HARNESS_EVAL_SCENARIO_BUDGET_MS', String(deadlineMs)));
  const matrixBudgetMs = Number(integer('HARNESS_EVAL_MATRIX_BUDGET_MS', String(deadlineMs)));
  const maxOutputBytes = Number(integer('HARNESS_EVAL_MAX_OUTPUT_BYTES', '1048576'));
  const options = validateHostSuiteOptions({
    packageArtifact: candidate,
    expectedPackageSha256: expectedDigest,
    model: required('HARNESS_EVAL_MODEL'),
    outputDir,
    concurrency: '1',
    scenarioBudgetMs: String(Math.min(scenarioBudgetMs, deadlineMs)),
    matrixBudgetMs: String(Math.max(matrixBudgetMs, scenarioBudgetMs)),
    maxOutputBytes: String(maxOutputBytes),
  });
  const remainingMs = Math.max(1, deadlineMs - Date.now());
  const attemptSignal = AbortSignal.timeout(remainingMs);
  let result = await executeReasoningScenario(
    options,
    scenarioId,
    {
      signal: attemptSignal,
      deadlineMs,
    },
    runtime,
  );
  // Contaminated evidence never reaches the semantic judge: the polluted channel
  // proves no Host behavior conclusion, and no review may overturn it.
  if (
    result.outcome === 'evaluator-inconclusive' &&
    result.evidence.semanticReviewRequest &&
    result.evidence.isolation?.contaminated !== true
  ) {
    const remainingForJudge = Math.max(1, deadlineMs - Date.now());
    try {
      const review = await runJudge({
        criteria: [result.evidence.semanticReviewRequest],
        evidence: [
          { ref: 'trace', content: JSON.stringify(result.evidence.commandTrace) },
          { ref: 'structural', content: JSON.stringify(result.evidence) },
          {
            ref: 'fixture',
            content: JSON.stringify(getReasoningScenario(scenarioId).fixture.facts),
          },
        ],
        workspace: outputDir,
        model: options.model,
        signal: AbortSignal.timeout(remainingForJudge),
        outputFile: join(outputDir, 'semantic-review.json'),
      });
      const calibration = judgeCalibration(options.model);
      result = calibration.releaseBlocking
        ? resolveReasoningSemanticVerdict(result, review)
        : resolveReasoningSemanticVerdict(
            result,
            null,
            `semantic judge advisory-only: ${calibration.reason ?? 'not calibrated'}`,
          );
    } catch (error) {
      result = resolveReasoningSemanticVerdict(
        result,
        null,
        `semantic judge unavailable: ${String(error)}`,
      );
    }
  }
  writeReasoningRecord({
    outputDir,
    scenarioId,
    expectedDigest,
    model: options.model,
    host,
    result,
  });
  process.stdout.write(
    `${JSON.stringify({ scenarioId, outcome: result.outcome, termination: reasoningExecutionTermination(result) })}\n`,
  );
}
