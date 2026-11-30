import { existsSync, realpathSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { readNpmPackageTarball } from '../../../../../scripts/release/package/npm-tarball.js';
import type { ArmCapabilities, ValueArm, ValueArmId } from '../contract/value-contract-types.js';

interface ValueArtifactBinding {
  path: string;
  sha256: string;
}

export interface ValueRunBindings {
  baseline: ValueArtifactBinding;
  candidate: ValueArtifactBinding;
}

export interface ValueArmBinding {
  armId: ValueArmId;
  candidateBinding: ValueArm['candidateBinding'];
  /** Digest recorded in candidateArtifactSha256 for this arm's trials. */
  boundSha256: string;
  /** Tarball installed into the trial workspace; null means no Harness package is installed. */
  artifactPath: string | null;
  packageSource: 'none' | 'baseline-artifact' | 'candidate-artifact';
}

const SHA256_PATTERN = /^[a-f0-9]{64}$/u;

function validateArtifact(
  label: string,
  path: string,
  expectedSha256: string,
): ValueArtifactBinding {
  if (!isAbsolute(path)) throw new Error(`${label} artifact path must be absolute: ${path}`);
  if (!SHA256_PATTERN.test(expectedSha256)) {
    throw new Error(`${label} SHA-256 must contain 64 lowercase hex characters`);
  }
  if (!existsSync(path)) throw new Error(`${label} artifact does not exist: ${path}`);
  const actual = readNpmPackageTarball(path).sha256;
  if (actual !== expectedSha256) {
    throw new Error(
      `${label} artifact SHA-256 mismatch: expected ${expectedSha256}, received ${actual}`,
    );
  }
  return { path, sha256: actual };
}

/**
 * Bind the two Harness arms to distinct exact artifacts. The baseline is an independent frozen
 * package; the candidate is the exact tarball under test. Reusing one artifact for both arms is
 * forbidden because it would silently erase the contrast (T08-04).
 */
export function resolveValueRunBindings(input: {
  baselineArtifact: string;
  baselineSha256: string;
  candidateArtifact: string;
  candidateSha256: string;
}): ValueRunBindings {
  const baseline = validateArtifact('Baseline', input.baselineArtifact, input.baselineSha256);
  const candidate = validateArtifact('Candidate', input.candidateArtifact, input.candidateSha256);
  if (baseline.sha256 === candidate.sha256) {
    throw new Error('Baseline and candidate artifacts must differ; arm mixing is forbidden');
  }
  if (realpathSync(baseline.path) === realpathSync(candidate.path)) {
    throw new Error('Baseline and candidate must be separate artifact files');
  }
  return { baseline, candidate };
}

/**
 * Fixture-config arms install no Harness package. Their trials bind the tooling candidate digest
 * (the candidate generation whose runner materialized the arm-neutral fixtures), and the record
 * keeps installedPackageSha256=null so no reader can mistake them for Harness runs.
 */
export function valueArmBinding(armId: ValueArmId, bindings: ValueRunBindings): ValueArmBinding {
  if (armId === 'current-harness') {
    return {
      armId,
      candidateBinding: 'baseline-artifact',
      boundSha256: bindings.baseline.sha256,
      artifactPath: bindings.baseline.path,
      packageSource: 'baseline-artifact',
    };
  }
  if (armId === 'final-candidate') {
    return {
      armId,
      candidateBinding: 'candidate-artifact',
      boundSha256: bindings.candidate.sha256,
      artifactPath: bindings.candidate.path,
      packageSource: 'candidate-artifact',
    };
  }
  return {
    armId,
    candidateBinding: 'fixture-config',
    boundSha256: bindings.candidate.sha256,
    artifactPath: null,
    packageSource: 'none',
  };
}

/** Structural capability profile per arm; unavailable capabilities stay false and are reported. */
export function armCapabilities(arm: ValueArm): ArmCapabilities {
  if (arm.memoryAccess === 'harness') {
    return {
      memoryRead: true,
      memoryWrite: true,
      profile: true,
      task: true,
      handoff: true,
      guidance: arm.harnessGuidance,
    };
  }
  if (arm.memoryAccess === 'fulltext-only') {
    return {
      memoryRead: true,
      memoryWrite: true,
      profile: false,
      task: false,
      handoff: false,
      guidance: false,
    };
  }
  return {
    memoryRead: false,
    memoryWrite: false,
    profile: false,
    task: false,
    handoff: false,
    guidance: false,
  };
}

export interface ArmBindingRecordFields {
  armId: ValueArmId;
  candidateBinding: string;
  candidateArtifactSha256: string;
  installedPackageSha256: string | null;
}

/** Reject any trial record whose package binding drifted from its arm (cross-arm mixing). */
export function assertRecordArmBinding(
  record: ArmBindingRecordFields,
  bindings: ValueRunBindings,
): void {
  const expected = valueArmBinding(record.armId, bindings);
  if (record.candidateBinding !== expected.candidateBinding) {
    throw new Error(`Arm ${record.armId}: candidateBinding must be ${expected.candidateBinding}`);
  }
  if (record.candidateArtifactSha256 !== expected.boundSha256) {
    throw new Error(`Arm ${record.armId}: trial digest does not match the bound artifact`);
  }
  const expectedInstall = expected.artifactPath === null ? null : expected.boundSha256;
  if (record.installedPackageSha256 !== expectedInstall) {
    throw new Error(`Arm ${record.armId}: installed package does not match the arm binding`);
  }
}
