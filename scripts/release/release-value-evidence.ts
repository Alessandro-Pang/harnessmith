import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadValueContract } from '@kyrbis/evaluation/value/value-contract';
import { assertValueReportRawEvidence } from '@kyrbis/evaluation/value/value-release-evidence';
import type { ValueReport } from '@kyrbis/evaluation/value/value-report';
import writeFileAtomic from 'write-file-atomic';

/**
 * Release binding for the frozen four-arm value contrast. The release gate only accepts a
 * `measured` report from a `frozen` contract with no negative transfer, bound to the exact
 * candidate artifact and the prepared HEAD. The summary JSON is never trusted on its own: the
 * raw arm×cell trials and their transcript/state/command evidence are re-read and the checks,
 * outcomes and negative transfer recomputed (see assertValueReportRawEvidence). A
 * proposed/inconclusive report, a detected negative transfer, or missing/unverifiable evidence
 * can never satisfy a release (T00-02/T08-04).
 */
export interface ReleaseValueEvidence {
  schemaVersion: 2;
  reportPath: string;
  candidateSha256: string;
  head: string;
  corpusDigest: string;
  evaluatorContractSha256: string;
  /** SHA-256 of the exact report bytes, persisted at prepare and re-verified on resume. */
  reportSha256: string;
}

interface ValueReportExpectation {
  packageArtifactSha256: string;
  head: string;
  corpusDigest: string;
  evaluatorContractSha256: string;
}

const sha256Pattern = /^[a-f0-9]{64}$/u;
const headPattern = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u;

/** Build the current-worktree expectation for one exact candidate/HEAD pair. */
function currentValueReportExpectation(
  packageArtifactSha256: string,
  head: string,
): ValueReportExpectation {
  const contract = loadValueContract();
  return {
    packageArtifactSha256,
    head,
    corpusDigest: contract.corpusDigest,
    evaluatorContractSha256: contract.evaluatorContractSha256,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** Validate one parsed value report against the exact candidate/HEAD/contract expectation. */
function releaseValueReportIsValid(
  value: unknown,
  expected: ValueReportExpectation,
): value is ValueReport {
  if (!isRecord(value)) return false;
  const report = value as Partial<ValueReport>;
  if (report.schemaVersion !== 1 || report.recordType !== 'value-comparison-report') return false;
  if (report.result !== 'measured') return false;
  if (report.rerunAllArms !== false) return false;
  if (!Array.isArray(report.validationErrors) || report.validationErrors.length !== 0) return false;
  if (!isRecord(report.contract)) return false;
  if (report.contract.freezeStatus !== 'frozen') return false;
  if (report.contract.corpusDigest !== expected.corpusDigest) return false;
  if (report.contract.evaluatorContractSha256 !== expected.evaluatorContractSha256) return false;
  if (typeof report.head !== 'string' || !headPattern.test(report.head)) return false;
  if (report.head !== expected.head) return false;
  if (!isRecord(report.bindings) || !isRecord(report.bindings.candidate)) return false;
  if (report.bindings.candidate.sha256 !== expected.packageArtifactSha256) return false;
  if (!isRecord(report.negativeTransfer) || report.negativeTransfer.status !== 'none') return false;
  return true;
}

/** SHA-256 of the exact report file bytes, for the persisted prepare/resume binding. */
export function valueReportFileSha256(path: string): string {
  return createHash('sha256')
    .update(readFileSync(resolve(path)))
    .digest('hex');
}

/**
 * Persist the value binding for one prepared candidate/HEAD and return the digest triple carried by
 * the schema-6 state/attestation. The report bytes are hashed once so the state and the evidence
 * file always agree on reportSha256.
 */
export function persistReleaseValueBinding(
  directory: string,
  reportPath: string,
  candidateSha256: string,
  head: string,
  contract: { corpusDigest: string; evaluatorContractSha256: string },
): { corpusDigest: string; evaluatorContractSha256: string; valueReportSha256: string } {
  const reportSha256 = valueReportFileSha256(reportPath);
  writeReleaseValueEvidence(directory, {
    schemaVersion: 2,
    reportPath,
    candidateSha256,
    head,
    corpusDigest: contract.corpusDigest,
    evaluatorContractSha256: contract.evaluatorContractSha256,
    reportSha256,
  });
  return {
    corpusDigest: contract.corpusDigest,
    evaluatorContractSha256: contract.evaluatorContractSha256,
    valueReportSha256: reportSha256,
  };
}

/** Require and validate the frozen measured four-arm value report for one exact candidate/HEAD. */
export function requireReleaseValueReport(
  valueReportPath: string | undefined,
  packageArtifactSha256: string,
  preparedHead: string,
): ValueReport {
  const valuePath = valueReportPath ?? process.env.HARNESS_VALUE_REPORT;
  if (!valuePath) {
    throw new Error(
      'Release requires a frozen measured four-arm value report bound to this candidate/HEAD; provide --value-report. Without real value evidence the release fails closed.',
    );
  }
  return loadReleaseValueReport(
    valuePath,
    currentValueReportExpectation(packageArtifactSha256, preparedHead),
  );
}

/** Read and strictly validate the four-arm value report for one release candidate/HEAD. */
function loadReleaseValueReport(path: string, expected: ValueReportExpectation): ValueReport {
  const resolved = resolve(path);
  if (!existsSync(resolved) || !lstatSync(resolved).isFile()) {
    throw new Error(`Release value report is missing: ${resolved}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(resolved, 'utf8'));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Invalid release value report ${resolved}: ${message}`);
  }
  if (!releaseValueReportIsValid(parsed, expected)) {
    throw new Error(
      `Release value report does not satisfy the frozen measured four-arm gate for this candidate/HEAD: ${resolved}`,
    );
  }
  // Never trust the summary alone: re-read and recompute the raw arm×cell evidence.
  assertValueReportRawEvidence(parsed, resolved);
  return parsed;
}

function evidencePath(directory: string): string {
  return join(directory, 'value-evidence.json');
}

export function writeReleaseValueEvidence(directory: string, evidence: ReleaseValueEvidence): void {
  writeFileAtomic.sync(evidencePath(directory), `${JSON.stringify(evidence, null, 2)}\n`, {
    mode: 0o600,
  });
}

/**
 * Re-prove the persisted frozen measured four-arm binding for one prepared candidate/HEAD on
 * resume. The report bytes must still hash to the persisted reportSha256, and the raw evidence is
 * re-loaded and recomputed; a missing or drifted report fails closed instead of publishing on
 * stale evidence.
 */
export function assertPreparedValueEvidence(
  directory: string,
  artifactSha256: string,
  preparedHead: string,
): void {
  const valueEvidence = readReleaseValueEvidence(directory);
  if (valueEvidence.candidateSha256 !== artifactSha256 || valueEvidence.head !== preparedHead) {
    throw new Error('Prepared release value evidence does not match the candidate/HEAD');
  }
  const expectation = currentValueReportExpectation(artifactSha256, preparedHead);
  if (
    valueEvidence.corpusDigest !== expectation.corpusDigest ||
    valueEvidence.evaluatorContractSha256 !== expectation.evaluatorContractSha256
  ) {
    throw new Error('Prepared release value contract drifted from the current worktree');
  }
  if (!existsSync(valueEvidence.reportPath)) {
    throw new Error(`Release value report is missing: ${valueEvidence.reportPath}`);
  }
  if (valueReportFileSha256(valueEvidence.reportPath) !== valueEvidence.reportSha256) {
    throw new Error(
      'Prepared release value report bytes changed after prepare (reportSha256 drift)',
    );
  }
  loadReleaseValueReport(valueEvidence.reportPath, expectation);
}

/** Read the persisted value binding; malformed or absent evidence fails closed on resume. */
function readReleaseValueEvidence(directory: string): ReleaseValueEvidence {
  const path = evidencePath(directory);
  if (!existsSync(path) || !lstatSync(path).isFile()) {
    throw new Error(`Release value evidence is missing: ${path}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Invalid release value evidence ${path}: ${message}`);
  }
  if (!isRecord(parsed)) throw new Error(`Invalid release value evidence structure: ${path}`);
  const evidence = parsed as Partial<ReleaseValueEvidence>;
  if (
    evidence.schemaVersion !== 2 ||
    typeof evidence.reportPath !== 'string' ||
    typeof evidence.candidateSha256 !== 'string' ||
    !sha256Pattern.test(evidence.candidateSha256) ||
    typeof evidence.head !== 'string' ||
    !headPattern.test(evidence.head) ||
    typeof evidence.corpusDigest !== 'string' ||
    !sha256Pattern.test(evidence.corpusDigest) ||
    typeof evidence.evaluatorContractSha256 !== 'string' ||
    !sha256Pattern.test(evidence.evaluatorContractSha256) ||
    typeof evidence.reportSha256 !== 'string' ||
    !sha256Pattern.test(evidence.reportSha256)
  ) {
    throw new Error(`Invalid release value evidence structure: ${path}`);
  }
  return evidence as ReleaseValueEvidence;
}
