import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type {
  EvaluationEvidence,
  InheritedEvaluationSource,
} from '@kyrbis/evaluation/contracts/eval-contract';
import {
  repositoryRoot,
  requiredEvaluationAdapters,
} from '@kyrbis/evaluation/records/eval-fingerprint';
import writeFileAtomic from 'write-file-atomic';
import { readNpmPackageTarball } from './package/npm-tarball.js';
import { releaseEvaluationEvidenceIsValid } from './release-evaluation-evidence.js';
import { assertPreparedValueEvidence } from './release-value-evidence.js';

export { releaseEvaluationEvidenceIsValid } from './release-evaluation-evidence.js';
export { releaseRiskAcceptanceIsValid } from './risk/release-risk-validation.js';

/** Frozen value-contrast binding carried by the state and attestation (schema 6). */
export interface ReleaseValueBinding {
  corpusDigest: string;
  evaluatorContractSha256: string;
  valueReportSha256: string;
}

export interface ReleaseState {
  schemaVersion: 6;
  status: 'prepared' | 'published';
  artifactPath: string;
  artifactSha256: string;
  packageVersion: string;
  preparedAt: string;
  preparedHead: string;
  publishedAt?: string;
  /** Binding to the frozen four-arm value evidence; risk exceptions are no longer accepted. */
  value: ReleaseValueBinding;
  evaluation: {
    assurance: 'maintainer-attested-structure';
    coverageCount: number;
    exactArtifactCoverageCount: number;
    inheritedBehaviorCoverageCount: number;
    inheritedFrom: InheritedEvaluationSource[];
    evidence: EvaluationEvidence;
    packageArtifactSha256: string;
    behaviorSha256: string;
    harnessVersion: string;
    rulesSha256: string;
    scenarios: Record<string, string>;
    /** Full registry case identity → contract fingerprint map for exact suite cells. */
    cases: Record<string, string>;
    requiredHosts: string[];
  };
}

export interface ReleaseRiskAcceptance {
  schemaVersion: 1;
  acceptedAt: string;
  authorizedBy: 'user';
  reason: string;
  uncoveredScenarios: string[];
  infraBlockedScenarios?: string[];
  packageVersion: string;
  packageArtifactSha256: string;
}

export function releaseStateDirectory(configured?: string): string {
  const directory = resolve(repositoryRoot, configured ?? '.release');
  if (existsSync(directory)) {
    const stat = lstatSync(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink()) {
      throw new Error(`Release state directory must be a real directory: ${directory}`);
    }
  } else {
    mkdirSync(directory, { mode: 0o700, recursive: true });
  }
  chmodSync(directory, 0o700);
  return directory;
}

function statePath(directory: string): string {
  return join(directory, 'release-state.json');
}

const sha256Pattern = /^[a-f0-9]{64}$/u;

function isStringRecord(value: unknown): value is Record<string, string> {
  return (
    !!value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).length > 0 &&
    Object.values(value).every((entry) => typeof entry === 'string' && sha256Pattern.test(entry))
  );
}

function hasValidEvaluation(value: unknown, artifactSha256: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const evaluation = value as Partial<ReleaseState['evaluation']> & { riskAcceptance?: unknown };
  const casesRecord = isStringRecord(evaluation.cases) ? evaluation.cases : undefined;
  const evidenceValid = releaseEvaluationEvidenceIsValid(
    evaluation.evidence,
    Number(evaluation.exactArtifactCoverageCount),
    Number(evaluation.inheritedBehaviorCoverageCount),
    Array.isArray(evaluation.inheritedFrom) ? evaluation.inheritedFrom : [],
    Array.isArray(evaluation.requiredHosts) ? evaluation.requiredHosts : [],
    isStringRecord(evaluation.scenarios) ? evaluation.scenarios : {},
    casesRecord,
  );
  return (
    // Risk assurance and inherited coverage are rejected on every reader/prepare/resume path;
    // only exact-artifact structure coverage equal to the total coverage is accepted.
    evaluation.assurance === 'maintainer-attested-structure' &&
    evaluation.riskAcceptance === undefined &&
    Number.isSafeInteger(evaluation.coverageCount) &&
    Number(evaluation.coverageCount) >= 0 &&
    Number.isSafeInteger(evaluation.exactArtifactCoverageCount) &&
    Number(evaluation.exactArtifactCoverageCount) >= 0 &&
    Number.isSafeInteger(evaluation.inheritedBehaviorCoverageCount) &&
    Number(evaluation.inheritedBehaviorCoverageCount) === 0 &&
    Number(evaluation.exactArtifactCoverageCount) === Number(evaluation.coverageCount) &&
    Array.isArray(evaluation.inheritedFrom) &&
    evaluation.inheritedFrom.length === 0 &&
    typeof evaluation.packageArtifactSha256 === 'string' &&
    sha256Pattern.test(evaluation.packageArtifactSha256) &&
    evaluation.packageArtifactSha256 === artifactSha256 &&
    typeof evaluation.behaviorSha256 === 'string' &&
    sha256Pattern.test(evaluation.behaviorSha256) &&
    typeof evaluation.harnessVersion === 'string' &&
    evaluation.harnessVersion.length > 0 &&
    typeof evaluation.rulesSha256 === 'string' &&
    sha256Pattern.test(evaluation.rulesSha256) &&
    isStringRecord(evaluation.scenarios) &&
    Array.isArray(evaluation.requiredHosts) &&
    JSON.stringify(evaluation.requiredHosts) === JSON.stringify(requiredEvaluationAdapters) &&
    evidenceValid &&
    evaluation.evidence?.infraBlocked.length === 0 &&
    !!casesRecord &&
    Number(evaluation.coverageCount) >=
      evaluation.requiredHosts.length * Object.keys(casesRecord).length
  );
}

export function readReleaseState(directory: string): ReleaseState | undefined {
  const path = statePath(directory);
  if (!existsSync(path)) return undefined;
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.isSymbolicLink()) {
    throw new Error(`Release state must be a regular file: ${path}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Invalid release state: ${message}`);
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new Error(`Invalid release state structure: ${path}`);
  }
  const state = parsed as Partial<ReleaseState>;
  if (
    Number(state.schemaVersion) !== 6 ||
    !['prepared', 'published'].includes(String(state.status)) ||
    typeof state.artifactPath !== 'string' ||
    typeof state.artifactSha256 !== 'string' ||
    !sha256Pattern.test(String(state.artifactSha256)) ||
    typeof state.packageVersion !== 'string' ||
    typeof state.preparedAt !== 'string' ||
    typeof state.preparedHead !== 'string' ||
    !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(state.preparedHead) ||
    !hasValidValueBinding(state.value) ||
    !hasValidEvaluation(state.evaluation, state.artifactSha256)
  ) {
    throw new Error(`Invalid release state structure: ${path}`);
  }
  return parsed as ReleaseState;
}

/** The schema-6 value binding must carry three well-formed SHA-256 digests. */
export function hasValidValueBinding(value: unknown): value is ReleaseValueBinding {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const binding = value as Partial<ReleaseValueBinding>;
  const isDigest = (input: unknown): input is string =>
    typeof input === 'string' && sha256Pattern.test(input);
  return (
    isDigest(binding.corpusDigest) &&
    isDigest(binding.evaluatorContractSha256) &&
    isDigest(binding.valueReportSha256)
  );
}

export function writeReleaseState(directory: string, state: ReleaseState): void {
  const target = statePath(directory);
  writeFileAtomic.sync(target, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  chmodSync(target, 0o600);
}

export function checkedPreparedState(directory: string, state: ReleaseState): ReleaseState {
  if (state.status === 'published') {
    throw new Error(
      `Release ${state.packageVersion} is already recorded as published; provide a new candidate to prepare another release`,
    );
  }
  // Re-prove the shared exact-artifact-only evaluation gate on every prepared/resume/finalize
  // consumption, not just the initial read, so a state object can never bypass it.
  if (!hasValidEvaluation(state.evaluation, state.artifactSha256)) {
    throw new Error(`Invalid release state structure: ${statePath(directory)}`);
  }
  const artifact = resolve(state.artifactPath);
  if (dirname(artifact) !== directory) {
    throw new Error(`Prepared release artifact escaped its state directory: ${artifact}`);
  }
  if (!existsSync(artifact)) throw new Error(`Prepared release artifact is missing: ${artifact}`);
  let actual: string;
  try {
    actual = readNpmPackageTarball(artifact).sha256;
  } catch {
    throw new Error(`Prepared release artifact changed after checks: ${artifact}`);
  }
  if (actual !== state.artifactSha256) {
    throw new Error(`Prepared release artifact changed after checks: ${artifact}`);
  }
  // Resume must re-prove the frozen measured four-arm value binding for the same candidate/HEAD.
  assertPreparedValueEvidence(directory, state.artifactSha256, state.preparedHead);
  return { ...state, artifactPath: artifact };
}

/** Resume re-proves the current full HEAD; drift invalidates the snapshot and requires re-prepare. */
export function checkedResumeState(
  directory: string,
  state: ReleaseState,
  currentHead: string,
): ReleaseState {
  if (currentHead !== state.preparedHead) {
    throw new Error(
      `Current HEAD ${currentHead} does not match preparedHead ${state.preparedHead}; re-run release:prepare for the new HEAD`,
    );
  }
  return checkedPreparedState(directory, state);
}
