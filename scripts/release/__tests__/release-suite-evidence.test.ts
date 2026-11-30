import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { evaluationScenarioFingerprints } from '@kyrbis/evaluation/records/eval-fingerprint';
import type { HostSuiteSummary } from '@kyrbis/evaluation/suites/eval-host-suite';
import {
  evaluationCaseFingerprints,
  evaluationRegistry,
} from '@kyrbis/evaluation/suites/eval-suite-registry';
import { onTestFinished, test } from 'vitest';
import { suiteGateResult } from '../../../packages/evaluation/src/contracts/eval-suite-result.js';
import { createReleaseAttestation, verifyReleaseAttestation } from '../release-attestation.js';
import { releaseEvaluationEvidenceIsValid } from '../release-evaluation-evidence.js';
import { type ReleaseState, readReleaseState, writeReleaseState } from '../release-state.js';

function temporaryDirectory(): string {
  const path = mkdtempSync(join(tmpdir(), 'kyrbis-suite-release-'));
  onTestFinished(() => rmSync(path, { force: true, recursive: true }));
  return path;
}

const packageArtifactSha256 = 'a'.repeat(64);
const behaviorSha256 = 'b'.repeat(64);
const rulesSha256 = 'c'.repeat(64);
const preparedHead = 'a'.repeat(40);
const valueBinding = {
  corpusDigest: 'e'.repeat(64),
  evaluatorContractSha256: 'f'.repeat(64),
  valueReportSha256: '1'.repeat(64),
};

function suiteResult() {
  const entries = evaluationRegistry();
  const suite = {
    host: { adapter: 'codex' },
    results: entries.map((entry) => ({
      scenarioId: entry.id,
      outcome: 'passed',
      termination: 'completed',
      attempts: 1,
      transportFailures: 0,
    })),
  } as unknown as HostSuiteSummary;
  return suiteGateResult(suite, { packageArtifactSha256, behaviorSha256 }, 30, ['codex']);
}

test('suiteGateResult emits full-case exact cells bound to the case fingerprint map', () => {
  const gate = suiteResult();
  const entries = evaluationRegistry();
  assert.equal(gate.evidence.exact.length, entries.length);
  assert.deepEqual(gate.evidence.exact, entries.map((entry) => `codex/${entry.id}`).sort());
  assert.deepEqual(gate.cases, evaluationCaseFingerprints());
  assert.equal(gate.inheritedBehaviorCoverageCount, 0);
  assert.deepEqual(gate.evidence.inherited, []);
  assert.deepEqual(gate.evidence.infraBlocked, []);
  // Behavior case fingerprints agree with the standalone behavior scenario contract.
  const scenarios = evaluationScenarioFingerprints();
  for (const [id, fingerprint] of Object.entries(scenarios)) {
    assert.equal(gate.cases[`behavior:${id}`], fingerprint);
  }
});

test('release evidence accepts the suite full-case matrix only with the case fingerprint binding', () => {
  const gate = suiteResult();
  const scenarios = evaluationScenarioFingerprints();
  assert.equal(
    releaseEvaluationEvidenceIsValid(
      gate.evidence,
      gate.exactArtifactCoverageCount,
      gate.inheritedBehaviorCoverageCount,
      gate.inheritedFrom,
      ['codex'],
      scenarios,
      gate.cases,
    ),
    true,
  );
  // Without the case map the bare behavior matrix cannot match full-case cells.
  assert.equal(
    releaseEvaluationEvidenceIsValid(
      gate.evidence,
      gate.exactArtifactCoverageCount,
      0,
      [],
      ['codex'],
      scenarios,
    ),
    false,
  );
});

test('release evidence rejects tampered case fingerprints and unknown exact cells', () => {
  const gate = suiteResult();
  const scenarios = evaluationScenarioFingerprints();
  const firstCase = evaluationRegistry()[0]?.id ?? '';
  assert.equal(
    releaseEvaluationEvidenceIsValid(
      gate.evidence,
      gate.exactArtifactCoverageCount,
      0,
      [],
      ['codex'],
      scenarios,
      { ...gate.cases, [firstCase]: 'not-a-digest' },
    ),
    false,
  );
  assert.equal(
    releaseEvaluationEvidenceIsValid(
      { ...gate.evidence, exact: [...gate.evidence.exact, 'codex/behavior:not-a-case'] },
      gate.exactArtifactCoverageCount + 1,
      0,
      [],
      ['codex'],
      scenarios,
      gate.cases,
    ),
    false,
  );
});

test('suite gate result round-trips through release state and attestation end to end', () => {
  const gate = suiteResult();
  const scenarios = evaluationScenarioFingerprints();
  const directory = temporaryDirectory();
  const state: ReleaseState = {
    schemaVersion: 6,
    status: 'prepared',
    artifactPath: join(directory, 'candidate.tgz'),
    artifactSha256: packageArtifactSha256,
    packageVersion: '0.9.0',
    preparedAt: '2026-11-29T12:00:00.000Z',
    preparedHead,
    value: valueBinding,
    evaluation: {
      assurance: 'maintainer-attested-structure',
      coverageCount: gate.coverageCount,
      exactArtifactCoverageCount: gate.exactArtifactCoverageCount,
      inheritedBehaviorCoverageCount: gate.inheritedBehaviorCoverageCount,
      inheritedFrom: gate.inheritedFrom,
      evidence: gate.evidence,
      packageArtifactSha256,
      behaviorSha256,
      harnessVersion: '2.8.0',
      rulesSha256,
      scenarios,
      cases: gate.cases,
      requiredHosts: ['codex'],
    },
  };
  writeReleaseState(directory, state);
  const read = readReleaseState(directory);
  assert.ok(read);
  assert.deepEqual(read.evaluation.evidence.exact, gate.evidence.exact);
  assert.deepEqual(read.evaluation.cases, gate.cases);

  const attestation = createReleaseAttestation('kyrbis', read);
  const subject = {
    packageName: 'kyrbis',
    packageVersion: '0.9.0',
    tag: 'v0.9.0',
    artifactSha256: packageArtifactSha256,
    behaviorSha256,
    harnessVersion: '2.8.0',
    rulesSha256,
    scenarios,
    cases: gate.cases,
    requiredHosts: ['codex'],
    preparedHead,
    value: valueBinding,
  };
  assert.doesNotThrow(() => verifyReleaseAttestation(attestation, subject));
  // Drifted case fingerprints between attestation and candidate fail closed.
  assert.throws(
    () =>
      verifyReleaseAttestation(attestation, {
        ...subject,
        cases: { ...gate.cases, [evaluationRegistry()[0]?.id ?? '']: 'd'.repeat(64) },
      }),
    /does not cover the required Host evaluation matrix/,
  );
});

test('a prepared state without full-case binding cannot resume as current exact coverage', () => {
  const gate = suiteResult();
  const directory = temporaryDirectory();
  const state: ReleaseState = {
    schemaVersion: 6,
    status: 'prepared',
    artifactPath: join(directory, 'candidate.tgz'),
    artifactSha256: packageArtifactSha256,
    packageVersion: '0.9.0',
    preparedAt: '2026-11-29T12:00:00.000Z',
    preparedHead,
    value: valueBinding,
    evaluation: {
      assurance: 'maintainer-attested-structure',
      coverageCount: gate.coverageCount,
      exactArtifactCoverageCount: gate.exactArtifactCoverageCount,
      inheritedBehaviorCoverageCount: 0,
      inheritedFrom: [],
      evidence: gate.evidence,
      packageArtifactSha256,
      behaviorSha256,
      harnessVersion: '2.8.0',
      rulesSha256,
      scenarios: evaluationScenarioFingerprints(),
      cases: {},
      requiredHosts: ['codex'],
    },
  };
  writeReleaseState(directory, state);
  assert.throws(() => readReleaseState(directory), /Invalid release state structure/);
});
