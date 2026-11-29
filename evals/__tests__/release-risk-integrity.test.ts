import assert from 'node:assert/strict';
import { test } from 'vitest';
import {
  type ReleaseAttestation,
  verifyReleaseAttestation,
} from '../../scripts/release/release-attestation.js';
import { releaseRiskAcceptanceIsValid } from '../../scripts/release/release-state.js';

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
  assert.equal(
    releaseRiskAcceptanceIsValid(
      { ...acceptance, uncoveredScenarios: ['codex/one', 'codex/two'] },
      acceptance.packageArtifactSha256,
      acceptance.packageVersion,
      ['claude-code/one', 'claude-code/two'],
    ),
    false,
  );
  assert.equal(
    releaseRiskAcceptanceIsValid(
      { ...acceptance, infraBlockedScenarios: ['claude-code/three'] },
      acceptance.packageArtifactSha256,
      acceptance.packageVersion,
      ['claude-code/one', 'claude-code/two'],
    ),
    false,
  );
});

test('release attestation rejects a risk exception for only part of the uncovered matrix', () => {
  const digestValue = 'a'.repeat(64);
  const subject = {
    packageName: 'kyrbis',
    packageVersion: '0.7.0',
    tag: 'v0.7.0',
    artifactSha256: digestValue,
    behaviorSha256: 'b'.repeat(64),
    harnessVersion: '2.6.0',
    rulesSha256: 'c'.repeat(64),
    scenarios: { one: 'd'.repeat(64), two: 'e'.repeat(64) },
    requiredHosts: ['codex'],
  };
  const riskAcceptance = {
    schemaVersion: 1 as const,
    acceptedAt: '2026-08-26T09:00:00.000Z',
    authorizedBy: 'user' as const,
    reason: 'Accepted only one uncovered cell.',
    uncoveredScenarios: ['codex/one'],
    packageVersion: subject.packageVersion,
    packageArtifactSha256: subject.artifactSha256,
  };

  assert.throws(
    () =>
      verifyReleaseAttestation(
        {
          schemaVersion: 5,
          ...subject,
          coverageCount: 0,
          exactArtifactCoverageCount: 0,
          inheritedBehaviorCoverageCount: 0,
          inheritedFrom: [],
          evidence: {
            exact: [],
            inherited: [],
            infraBlocked: [],
          },
          assurance: 'maintainer-attested-risk-exception',
          riskAcceptance,
          preparedAt: '2026-08-26T09:05:00.000Z',
        },
        subject,
      ),
    /does not cover the required Host evaluation matrix/i,
  );
});

test('release attestation rejects overlapping passing and infrastructure-blocked evidence', () => {
  const digestValue = 'a'.repeat(64);
  const subject = {
    packageName: 'kyrbis',
    packageVersion: '0.9.0',
    tag: 'v0.9.0',
    artifactSha256: digestValue,
    behaviorSha256: 'b'.repeat(64),
    harnessVersion: '2.8.0',
    rulesSha256: 'c'.repeat(64),
    scenarios: { one: 'd'.repeat(64) },
    requiredHosts: ['codex'],
  };

  assert.throws(
    () =>
      verifyReleaseAttestation(
        {
          schemaVersion: 5,
          ...subject,
          coverageCount: 1,
          exactArtifactCoverageCount: 1,
          inheritedBehaviorCoverageCount: 0,
          inheritedFrom: [],
          evidence: {
            exact: ['codex/one'],
            inherited: [],
            infraBlocked: ['codex/one'],
          },
          assurance: 'maintainer-attested-structure',
          preparedAt: '2026-08-30T09:00:00.000Z',
        },
        subject,
      ),
    /Host evaluation evidence/i,
  );
});

test('release attestation accepts an infra-blocked subset only under an exact risk exception', () => {
  const digestValue = 'a'.repeat(64);
  const subject = {
    packageName: 'kyrbis',
    packageVersion: '0.9.0',
    tag: 'v0.9.0',
    artifactSha256: digestValue,
    behaviorSha256: 'b'.repeat(64),
    harnessVersion: '2.8.0',
    rulesSha256: 'c'.repeat(64),
    scenarios: { one: 'd'.repeat(64), two: 'e'.repeat(64) },
    requiredHosts: ['codex'],
  };
  const riskAcceptance = {
    schemaVersion: 1 as const,
    acceptedAt: '2026-08-30T09:00:00.000Z',
    authorizedBy: 'user' as const,
    reason: 'Accepted the exact uncovered matrix.',
    uncoveredScenarios: ['codex/one', 'codex/two'],
    infraBlockedScenarios: ['codex/two'],
    packageVersion: subject.packageVersion,
    packageArtifactSha256: subject.artifactSha256,
  };

  assert.doesNotThrow(() =>
    verifyReleaseAttestation(
      {
        schemaVersion: 5,
        ...subject,
        coverageCount: 0,
        exactArtifactCoverageCount: 0,
        inheritedBehaviorCoverageCount: 0,
        inheritedFrom: [],
        evidence: {
          exact: [],
          inherited: [],
          infraBlocked: ['codex/two'],
        },
        assurance: 'maintainer-attested-risk-exception',
        riskAcceptance,
        preparedAt: '2026-08-30T09:00:00.000Z',
      },
      subject,
    ),
  );
});

test('current release attestation requires exact artifact coverage and rejects inherited coverage fail-closed', () => {
  const subject = {
    packageName: 'kyrbis',
    packageVersion: '0.9.0',
    tag: 'v0.9.0',
    artifactSha256: 'a'.repeat(64),
    behaviorSha256: 'b'.repeat(64),
    harnessVersion: '2.8.0',
    rulesSha256: 'c'.repeat(64),
    scenarios: { one: 'd'.repeat(64) },
    requiredHosts: ['codex'],
  };
  const inheritedAttestation = {
    schemaVersion: 5 as const,
    ...subject,
    coverageCount: 1,
    exactArtifactCoverageCount: 0,
    inheritedBehaviorCoverageCount: 1,
    inheritedFrom: [{ packageVersion: '0.8.0', packageArtifactSha256: 'e'.repeat(64) }],
    evidence: {
      exact: [],
      inherited: [
        {
          cell: 'codex/one',
          packageVersion: '0.8.0',
          packageArtifactSha256: 'e'.repeat(64),
        },
      ],
      infraBlocked: [],
    },
    assurance: 'maintainer-attested-structure' as const,
    preparedAt: '2026-08-30T09:00:00.000Z',
  };

  assert.throws(
    () => verifyReleaseAttestation(inheritedAttestation, subject),
    /inherited.*historical|inherited.*exact/i,
  );
  assert.doesNotThrow(() =>
    verifyReleaseAttestation(
      {
        ...inheritedAttestation,
        exactArtifactCoverageCount: 1,
        inheritedBehaviorCoverageCount: 0,
        inheritedFrom: [],
        evidence: {
          exact: ['codex/one'],
          inherited: [],
          infraBlocked: [],
        },
      },
      subject,
    ),
  );
});

test('release attestation fails closed with a stable error for malformed inherited evidence', () => {
  const subject = {
    packageName: 'kyrbis',
    packageVersion: '0.9.0',
    tag: 'v0.9.0',
    artifactSha256: 'a'.repeat(64),
    behaviorSha256: 'b'.repeat(64),
    harnessVersion: '2.8.0',
    rulesSha256: 'c'.repeat(64),
    scenarios: { one: 'd'.repeat(64) },
    requiredHosts: ['codex'],
  };

  assert.throws(
    () =>
      verifyReleaseAttestation(
        {
          schemaVersion: 5,
          ...subject,
          coverageCount: 1,
          exactArtifactCoverageCount: 0,
          inheritedBehaviorCoverageCount: 1,
          inheritedFrom: [{ packageVersion: '0.8.0', packageArtifactSha256: 'e'.repeat(64) }],
          evidence: {
            exact: [],
            inherited: [null] as never,
            infraBlocked: [],
          },
          assurance: 'maintainer-attested-structure',
          preparedAt: '2026-08-30T09:00:00.000Z',
        },
        subject,
      ),
    /Host evaluation evidence is invalid/i,
  );
});

test('release attestation fails closed on legacy schema versions and missing evidence', () => {
  const subject = {
    packageName: 'kyrbis',
    packageVersion: '0.9.0',
    tag: 'v0.9.0',
    artifactSha256: 'a'.repeat(64),
    behaviorSha256: 'b'.repeat(64),
    harnessVersion: '2.8.0',
    rulesSha256: 'c'.repeat(64),
    scenarios: { one: 'd'.repeat(64) },
    requiredHosts: ['codex'],
  };
  const current: ReleaseAttestation = {
    schemaVersion: 5,
    ...subject,
    coverageCount: 1,
    exactArtifactCoverageCount: 1,
    inheritedBehaviorCoverageCount: 0,
    inheritedFrom: [],
    evidence: {
      exact: ['codex/one'],
      inherited: [],
      infraBlocked: [],
    },
    assurance: 'maintainer-attested-structure',
    preparedAt: '2026-08-30T09:00:00.000Z',
  };

  assert.doesNotThrow(() => verifyReleaseAttestation(current, subject));
  for (const schemaVersion of [2, 3, 4, 6]) {
    assert.throws(
      () => verifyReleaseAttestation({ ...current, schemaVersion: schemaVersion as 5 }, subject),
      /Unsupported release attestation schema/i,
    );
  }
  const { evidence: _evidence, ...withoutEvidence } = current;
  assert.throws(
    () => verifyReleaseAttestation(withoutEvidence as ReleaseAttestation, subject),
    /Host evaluation evidence is invalid/i,
  );
});
