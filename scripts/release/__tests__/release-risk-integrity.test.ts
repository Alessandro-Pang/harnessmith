import assert from 'node:assert/strict';
import { test } from 'vitest';
import {
  type ReleaseAttestation,
  type ReleaseSubject,
  verifyReleaseAttestation,
} from '../release-attestation.js';
import { releaseRiskAcceptanceIsValid } from '../release-state.js';

const preparedHead = 'a'.repeat(40);
const value = {
  corpusDigest: 'e'.repeat(64),
  evaluatorContractSha256: 'f'.repeat(64),
  valueReportSha256: '1'.repeat(64),
};

function baseSubject(): ReleaseSubject {
  return {
    packageName: 'kyrbis',
    packageVersion: '0.9.0',
    tag: 'v0.9.0',
    artifactSha256: 'a'.repeat(64),
    behaviorSha256: 'b'.repeat(64),
    harnessVersion: '2.8.0',
    rulesSha256: 'c'.repeat(64),
    scenarios: { one: 'd'.repeat(64) },
    requiredHosts: ['codex'],
    preparedHead,
    value,
  };
}

function baseAttestation(subject: ReleaseSubject): ReleaseAttestation {
  return {
    schemaVersion: 6,
    ...subject,
    coverageCount: 1,
    exactArtifactCoverageCount: 1,
    inheritedBehaviorCoverageCount: 0,
    inheritedFrom: [],
    evidence: { exact: ['codex/one'], inherited: [], infraBlocked: [] },
    assurance: 'maintainer-attested-structure',
    preparedAt: '2026-08-30T09:00:00.000Z',
  };
}

test('risk acceptance covers the exact canonical uncovered evaluation matrix', () => {
  const acceptance = {
    schemaVersion: 1 as const,
    acceptedAt: '2026-08-26T09:00:00.000Z',
    authorizedBy: 'user' as const,
    reason: 'Explicitly accepted the complete uncovered matrix.',
    uncoveredScenarios: ['claude-code/one', 'claude-code/two'],
    packageVersion: '0.7.0',
    packageArtifactSha256: 'a'.repeat(64),
  };

  assert.equal(
    releaseRiskAcceptanceIsValid(
      acceptance,
      acceptance.packageArtifactSha256,
      acceptance.packageVersion,
      ['claude-code/one', 'claude-code/two'],
    ),
    true,
  );
  assert.equal(
    releaseRiskAcceptanceIsValid(
      { ...acceptance, uncoveredScenarios: ['claude-code/one'] },
      acceptance.packageArtifactSha256,
      acceptance.packageVersion,
      ['claude-code/one', 'claude-code/two'],
    ),
    false,
  );
});

test('release attestation rejects any risk assurance, even with a complete risk acceptance', () => {
  const subject = baseSubject();
  const attestation = {
    ...baseAttestation(subject),
    coverageCount: 0,
    exactArtifactCoverageCount: 0,
    evidence: { exact: [], inherited: [], infraBlocked: [] },
    assurance: 'maintainer-attested-risk-exception',
    riskAcceptance: {
      schemaVersion: 1,
      acceptedAt: '2026-08-30T09:00:00.000Z',
      authorizedBy: 'user',
      reason: 'Accepted the exact uncovered matrix.',
      uncoveredScenarios: ['codex/one'],
      packageVersion: subject.packageVersion,
      packageArtifactSha256: subject.artifactSha256,
    },
  } as unknown as ReleaseAttestation;

  assert.throws(
    () => verifyReleaseAttestation(attestation, subject),
    /risk assurance is disabled/i,
  );
});

test('release attestation rejects a lingering riskAcceptance field on a structure attestation', () => {
  const subject = baseSubject();
  const attestation = {
    ...baseAttestation(subject),
    riskAcceptance: { schemaVersion: 1 },
  } as unknown as ReleaseAttestation;
  assert.throws(
    () => verifyReleaseAttestation(attestation, subject),
    /risk acceptance is disabled/i,
  );
});

test('release attestation rejects overlapping passing and infrastructure-blocked evidence', () => {
  const subject = baseSubject();
  const attestation = {
    ...baseAttestation(subject),
    evidence: { exact: ['codex/one'], inherited: [], infraBlocked: ['codex/one'] },
  };
  assert.throws(() => verifyReleaseAttestation(attestation, subject), /Host evaluation evidence/i);
});

test('release attestation rejects an infra-blocked subset now that risk exceptions are disabled', () => {
  const subject = baseSubject();
  const attestation = {
    ...baseAttestation(subject),
    coverageCount: 0,
    exactArtifactCoverageCount: 0,
    evidence: { exact: [], inherited: [], infraBlocked: ['codex/one'] },
  };
  assert.throws(
    () => verifyReleaseAttestation(attestation, subject),
    /does not cover the required Host evaluation matrix/i,
  );
});

test('current release attestation requires exact artifact coverage and rejects inherited coverage fail-closed', () => {
  const subject = baseSubject();
  const inheritedAttestation: ReleaseAttestation = {
    ...baseAttestation(subject),
    coverageCount: 1,
    exactArtifactCoverageCount: 0,
    inheritedBehaviorCoverageCount: 1,
    inheritedFrom: [{ packageVersion: '0.8.0', packageArtifactSha256: 'e'.repeat(64) }],
    evidence: {
      exact: [],
      inherited: [
        { cell: 'codex/one', packageVersion: '0.8.0', packageArtifactSha256: 'e'.repeat(64) },
      ],
      infraBlocked: [],
    },
  };

  assert.throws(
    () => verifyReleaseAttestation(inheritedAttestation, subject),
    /inherited.*historical|inherited.*exact/i,
  );
  assert.doesNotThrow(() => verifyReleaseAttestation(baseAttestation(subject), subject));
});

test('release attestation fails closed with a stable error for malformed inherited evidence', () => {
  const subject = baseSubject();
  const attestation = {
    ...baseAttestation(subject),
    coverageCount: 1,
    exactArtifactCoverageCount: 0,
    inheritedBehaviorCoverageCount: 1,
    inheritedFrom: [{ packageVersion: '0.8.0', packageArtifactSha256: 'e'.repeat(64) }],
    evidence: { exact: [], inherited: [null], infraBlocked: [] },
  } as unknown as ReleaseAttestation;
  assert.throws(
    () => verifyReleaseAttestation(attestation, subject),
    /Host evaluation evidence is invalid/i,
  );
});

test('release attestation binds preparedHead and the value contract/report digests', () => {
  const subject = baseSubject();
  assert.doesNotThrow(() => verifyReleaseAttestation(baseAttestation(subject), subject));
  assert.throws(
    () =>
      verifyReleaseAttestation(
        { ...baseAttestation(subject), preparedHead: 'b'.repeat(40) },
        subject,
      ),
    /preparedHead/i,
  );
  assert.throws(
    () =>
      verifyReleaseAttestation(
        { ...baseAttestation(subject), value: { ...value, valueReportSha256: '2'.repeat(64) } },
        subject,
      ),
    /value evidence binding/i,
  );
  assert.throws(
    () =>
      verifyReleaseAttestation(
        { ...baseAttestation(subject), value: { ...value, corpusDigest: 'not-a-digest' } },
        subject,
      ),
    /value evidence binding/i,
  );
});

test('release attestation fails closed on legacy schema versions and missing evidence', () => {
  const subject = baseSubject();
  const current = baseAttestation(subject);

  assert.doesNotThrow(() => verifyReleaseAttestation(current, subject));
  for (const schemaVersion of [2, 3, 4, 5]) {
    assert.throws(
      () => verifyReleaseAttestation({ ...current, schemaVersion: schemaVersion as 6 }, subject),
      /Unsupported release attestation schema/i,
    );
  }
  const { evidence: _evidence, ...withoutEvidence } = current;
  assert.throws(
    () => verifyReleaseAttestation(withoutEvidence as ReleaseAttestation, subject),
    /Host evaluation evidence is invalid/i,
  );
});
