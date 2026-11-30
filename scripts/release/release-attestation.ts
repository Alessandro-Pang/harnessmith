import type {
  EvaluationEvidence,
  InheritedEvaluationSource,
} from '@kyrbis/evaluation/contracts/eval-contract';
import { evaluateCoverage } from '@kyrbis/evaluation/contracts/eval-coverage';
import {
  hasValidValueBinding,
  type ReleaseState,
  type ReleaseValueBinding,
  releaseEvaluationEvidenceIsValid,
} from './release-state.js';

/**
 * Schema-6 release attestation. Risk exceptions are no longer representable: the only accepted
 * assurance is exact-artifact maintainer-attested structure, and the attestation binds the
 * candidate, the prepared HEAD, and the frozen value contract/report digests. Older schemas are
 * rejected outright (no migration), per the repository's destructive-update schema policy.
 */
export interface ReleaseAttestation {
  schemaVersion: 6;
  packageName: string;
  packageVersion: string;
  tag: string;
  artifactSha256: string;
  behaviorSha256: string;
  harnessVersion: string;
  rulesSha256: string;
  scenarios: Record<string, string>;
  /** Full registry case identity → contract fingerprint map for exact suite cells. */
  cases?: Record<string, string>;
  requiredHosts: string[];
  coverageCount: number;
  coverage?: { missing: string[] };
  exactArtifactCoverageCount: number;
  inheritedBehaviorCoverageCount: number;
  inheritedFrom: InheritedEvaluationSource[];
  evidence: EvaluationEvidence;
  assurance: 'maintainer-attested-structure';
  /** Full commit the release was prepared at; CI/finalize must match it. */
  preparedHead: string;
  /** Frozen four-arm value contract + report digest binding. */
  value: ReleaseValueBinding;
  preparedAt: string;
}

export interface ReleaseSubject {
  packageName: string;
  packageVersion: string;
  tag: string;
  artifactSha256: string;
  behaviorSha256: string;
  harnessVersion: string;
  rulesSha256: string;
  scenarios: Record<string, string>;
  cases?: Record<string, string>;
  requiredHosts: string[];
  preparedHead: string;
  value: ReleaseValueBinding;
}

const headPattern = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u;

export function attestationCoverageMissing(
  coverage: {
    memory: { missing: string[]; unmeasured?: string[] };
    scenarios: { missing: string[]; unmeasured?: string[] };
  } = evaluateCoverage(),
): string[] {
  return [
    ...new Set([
      ...coverage.memory.missing,
      ...(coverage.memory.unmeasured ?? []),
      ...coverage.scenarios.missing,
      ...(coverage.scenarios.unmeasured ?? []),
    ]),
  ];
}

export function createReleaseAttestation(
  packageName: string,
  state: ReleaseState,
): ReleaseAttestation {
  return {
    schemaVersion: 6,
    packageName,
    packageVersion: state.packageVersion,
    tag: `v${state.packageVersion}`,
    artifactSha256: state.artifactSha256,
    behaviorSha256: state.evaluation.behaviorSha256,
    harnessVersion: state.evaluation.harnessVersion,
    rulesSha256: state.evaluation.rulesSha256,
    scenarios: state.evaluation.scenarios,
    cases: state.evaluation.cases,
    requiredHosts: state.evaluation.requiredHosts,
    coverageCount: state.evaluation.coverageCount,
    coverage: { missing: attestationCoverageMissing() },
    exactArtifactCoverageCount: state.evaluation.exactArtifactCoverageCount,
    inheritedBehaviorCoverageCount: state.evaluation.inheritedBehaviorCoverageCount,
    inheritedFrom: state.evaluation.inheritedFrom,
    evidence: state.evaluation.evidence,
    assurance: state.evaluation.assurance,
    preparedHead: state.preparedHead,
    value: state.value,
    preparedAt: state.preparedAt,
  };
}

export function verifyReleaseAttestation(
  attestation: ReleaseAttestation,
  subject: ReleaseSubject,
): void {
  if (attestation.schemaVersion !== 6) {
    throw new Error('Unsupported release attestation schema');
  }
  // Risk assurance is rejected on every path; no exception is retained.
  if (attestation.assurance !== 'maintainer-attested-structure') {
    throw new Error(
      'Release attestation risk assurance is disabled; exact artifact coverage is required',
    );
  }
  if ((attestation as { riskAcceptance?: unknown }).riskAcceptance !== undefined) {
    throw new Error('Release attestation risk acceptance is disabled');
  }
  if (attestation.packageName !== subject.packageName) {
    throw new Error('Release attestation package name does not match the candidate');
  }
  if (attestation.packageVersion !== subject.packageVersion || attestation.tag !== subject.tag) {
    throw new Error('Release attestation version or tag does not match the candidate');
  }
  if (attestation.artifactSha256 !== subject.artifactSha256) {
    throw new Error('Release attestation artifact digest does not match the candidate');
  }
  if (attestation.behaviorSha256 !== subject.behaviorSha256) {
    throw new Error('Release attestation behavior fingerprint does not match the candidate');
  }
  if (
    attestation.harnessVersion !== subject.harnessVersion ||
    attestation.rulesSha256 !== subject.rulesSha256
  ) {
    throw new Error('Release attestation Harness rules do not match the candidate');
  }
  if (JSON.stringify(attestation.scenarios) !== JSON.stringify(subject.scenarios)) {
    throw new Error('Release attestation scenarios do not match the candidate');
  }
  if (JSON.stringify(attestation.requiredHosts) !== JSON.stringify(subject.requiredHosts)) {
    throw new Error('Release attestation required Hosts do not match release policy');
  }
  if (
    typeof attestation.preparedHead !== 'string' ||
    !headPattern.test(attestation.preparedHead) ||
    attestation.preparedHead !== subject.preparedHead
  ) {
    throw new Error('Release attestation preparedHead does not match the candidate binding');
  }
  if (
    !hasValidValueBinding(attestation.value) ||
    attestation.value.corpusDigest !== subject.value.corpusDigest ||
    attestation.value.evaluatorContractSha256 !== subject.value.evaluatorContractSha256 ||
    attestation.value.valueReportSha256 !== subject.value.valueReportSha256
  ) {
    throw new Error('Release attestation value evidence binding does not match the candidate');
  }
  const coverageShapeValid =
    attestation.exactArtifactCoverageCount + attestation.inheritedBehaviorCoverageCount !==
    attestation.coverageCount
      ? false
      : (attestation.inheritedBehaviorCoverageCount === 0
          ? attestation.inheritedFrom.length === 0
          : attestation.inheritedFrom.length > 0) && attestation.requiredHosts.length > 0;
  if (
    !releaseEvaluationEvidenceIsValid(
      attestation.evidence,
      attestation.exactArtifactCoverageCount,
      attestation.inheritedBehaviorCoverageCount,
      attestation.inheritedFrom,
      attestation.requiredHosts,
      attestation.scenarios,
      attestation.cases,
    )
  ) {
    throw new Error('Release attestation Host evaluation evidence is invalid');
  }
  if (attestation.inheritedBehaviorCoverageCount !== 0) {
    throw new Error(
      'Inherited Host evaluation coverage is historical read-only; current releases require exact artifact coverage',
    );
  }
  const attestedCases =
    attestation.cases && Object.keys(attestation.cases).length > 0 ? attestation.cases : undefined;
  const subjectCases =
    subject.cases && Object.keys(subject.cases).length > 0 ? subject.cases : undefined;
  const fullCoverage =
    attestation.evidence.infraBlocked.length === 0 &&
    attestation.coverageCount >=
      attestation.requiredHosts.length *
        Object.keys(attestedCases ?? attestation.scenarios).length &&
    (subjectCases ? JSON.stringify(attestedCases) === JSON.stringify(subjectCases) : true);
  if (!coverageShapeValid || !fullCoverage) {
    throw new Error('Release attestation does not cover the required Host evaluation matrix');
  }
}
