import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { defaultHeldOutSetPath, defaultRubricPath } from '../../scoring/model/calibration.js';
import type { SuiteCaseResult } from '../evidence/eval-suite-evidence.js';

export type SuiteJudgeArtifact = { path: string; sha256: string };
export type SuiteJudgeEvidence = {
  metaReport: SuiteJudgeArtifact;
  verdicts: SuiteJudgeArtifact;
  calibrationSet: SuiteJudgeArtifact;
  rubric: SuiteJudgeArtifact;
};

export function suiteNeedsJudgeEvidence(results: SuiteCaseResult[]): boolean {
  return results.some(
    (result) =>
      result.scenarioId.startsWith('reasoning:') &&
      result.scenarioId !== 'reasoning:reasoning-no-mode-negative' &&
      result.outcome === 'passed',
  );
}

function readJudgeSource(path: string): Buffer {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 8 * 1024 * 1024) {
    throw new Error(`Judge evidence must be a bounded regular file: ${path}`);
  }
  return readFileSync(path);
}

function persistJudgeArtifact(
  outputDir: string,
  path: string,
  sourcePath: string,
): SuiteJudgeArtifact {
  const content = readJudgeSource(sourcePath);
  writeFileSync(join(outputDir, path), content, { flag: 'wx' });
  return { path, sha256: createHash('sha256').update(content).digest('hex') };
}

/** Freeze the exact runtime Judge calibration inputs inside the suite evidence directory. */
export function persistSuiteJudgeEvidence(
  outputDir: string,
  results: SuiteCaseResult[],
): SuiteJudgeEvidence | undefined {
  if (!suiteNeedsJudgeEvidence(results)) return undefined;
  const reportPath = process.env.KYRBIS_JUDGE_META_REPORT;
  const verdictsPath = process.env.KYRBIS_JUDGE_VERDICTS;
  if (!reportPath || !verdictsPath) {
    throw new Error('Judge-resolved suite requires meta report and verdict evidence');
  }
  mkdirSync(join(outputDir, 'judge'), { recursive: true });
  return {
    metaReport: persistJudgeArtifact(outputDir, 'judge/meta-report.json', reportPath),
    verdicts: persistJudgeArtifact(outputDir, 'judge/verdicts.json', verdictsPath),
    calibrationSet: persistJudgeArtifact(
      outputDir,
      'judge/calibration-set.json',
      process.env.KYRBIS_JUDGE_SET ?? defaultHeldOutSetPath,
    ),
    rubric: persistJudgeArtifact(
      outputDir,
      'judge/rubric.json',
      process.env.KYRBIS_JUDGE_RUBRIC ?? defaultRubricPath,
    ),
  };
}
