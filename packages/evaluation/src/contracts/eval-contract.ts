import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  evaluationFingerprint,
  releaseArtifactPath,
  repositoryRoot,
  requiredEvaluationAdapters,
} from '../records/eval-fingerprint.js';
import type { EvaluationRecordOptions } from '../records/eval-records.js';
import { verifySuiteEvidence } from './eval-suite-gate.js';
import { suiteGateResult } from './eval-suite-result.js';

export { validateEvaluationRecords } from '../records/eval-records.js';

interface EvaluationGateOptions extends EvaluationRecordOptions {
  maxAgeDays?: number;
  packageArtifact?: string;
}
export interface InheritedEvaluationSource {
  packageVersion: string;
  packageArtifactSha256: string;
}
interface InheritedEvaluationCell extends InheritedEvaluationSource {
  cell: string;
}

export interface EvaluationEvidence {
  exact: string[];
  inherited: InheritedEvaluationCell[];
  infraBlocked: string[];
}

export interface EvaluationGateResult {
  valid: true;
  assurance: 'maintainer-attested-structure';
  packageArtifactSha256: string;
  behaviorSha256: string;
  coverageCount: number;
  exactArtifactCoverageCount: number;
  inheritedBehaviorCoverageCount: number;
  inheritedFrom: InheritedEvaluationSource[];
  evidence: EvaluationEvidence;
  hosts: string[];
  scenarios: string[];
  /** Full registry case identity → contract fingerprint map for exact-cell binding. */
  cases: Record<string, string>;
  maxAgeDays: number;
}

export function gateEvaluationRecords(options: EvaluationGateOptions = {}): EvaluationGateResult {
  const maxAgeDays = options.maxAgeDays ?? 30;
  if (!Number.isFinite(maxAgeDays) || maxAgeDays <= 0) {
    throw new Error('--max-age-days must be a positive number');
  }
  const current = evaluationFingerprint(releaseArtifactPath(options.packageArtifact));
  const directory = resolve(
    repositoryRoot,
    options.runsDirectory ?? process.env.HARNESS_EVAL_RUNS_DIR ?? '.agent-docs/host-evals/runs',
  );
  // Standalone behavior records are diagnostics only; the unified suite is the sole gate input.
  if (!existsSync(resolve(directory, 'suite-summary.json'))) {
    throw new Error(
      'A complete unified evaluation suite record is required; standalone behavior records cannot satisfy the release gate. Run pnpm run eval:codex to generate suite-summary.json for the current candidate.',
    );
  }
  return suiteGateResult(
    verifySuiteEvidence({
      directory,
      candidateSha256: current.packageArtifactSha256,
      maxAgeDays,
    }),
    current,
    maxAgeDays,
    [...requiredEvaluationAdapters],
  );
}
