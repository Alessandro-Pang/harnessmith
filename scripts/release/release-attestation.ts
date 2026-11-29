import type {
  EvaluationEvidence,
  InheritedEvaluationSource,
} from '@kyrbis/evaluation/contracts/eval-contract';
import { evaluateCoverage } from '@kyrbis/evaluation/contracts/eval-coverage';
import {
  evaluationMatrix,
  type ReleaseRiskAcceptance,
  type ReleaseState,
  releaseEvaluationEvidenceIsValid,
  releaseRiskAcceptanceIsValid,
} from './release-state.js';

export interface ReleaseAttestation {
  schemaVersion: 5;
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
  assurance: 'maintainer-attested-structure' | 'maintainer-attested-risk-exception';
  riskAcceptance?: ReleaseRiskAcceptance;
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
}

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
    schemaVersion: 5,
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
    ...(state.evaluation.riskAcceptance ? { riskAcceptance: state.evaluation.riskAcceptance } : {}),
    preparedAt: state.preparedAt,
  };
}

export function verifyReleaseAttestation(
  attestation: ReleaseAttestation,
  subject: ReleaseSubject,
): void {
  if (attestation.schemaVersion !== 5) {
    throw new Error('Unsupported release attestation schema');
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
    attestation.assurance === 'maintainer-attested-structure' &&
    !attestation.riskAcceptance &&
    attestation.evidence.infraBlocked.length === 0 &&
    attestation.coverageCount >=
      attestation.requiredHosts.length *
        Object.keys(attestedCases ?? attestation.scenarios).length &&
    (subjectCases ? JSON.stringify(attestedCases) === JSON.stringify(subjectCases) : true);
  const risk = attestation.riskAcceptance;
  const acceptedRisk =
    attestation.assurance === 'maintainer-attested-risk-exception' &&
    attestation.coverageCount === 0 &&
    releaseRiskAcceptanceIsValid(
      risk,
      subject.artifactSha256,
      subject.packageVersion,
      evaluationMatrix(subject.requiredHosts, subject.scenarios),
    ) &&
    JSON.stringify(attestation.evidence.infraBlocked) ===
      JSON.stringify(risk?.infraBlockedScenarios ?? []);
  if (!coverageShapeValid || (!fullCoverage && !acceptedRisk) || (fullCoverage && acceptedRisk)) {
    throw new Error('Release attestation does not cover the required Host evaluation matrix');
  }
}
