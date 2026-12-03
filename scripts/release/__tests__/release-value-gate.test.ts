import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import {
  candidateArtifact,
  currentFingerprint,
  digest,
  temporaryDirectory,
} from '../../../packages/evaluation/src/__tests__/run-fixture.js';
import {
  evaluationCaseFingerprints,
  evaluationRegistry,
} from '../../../packages/evaluation/src/suites/registry/eval-suite-registry.js';
import { loadValueContract } from '../../../packages/evaluation/src/value/contract/value-contract.js';
import { type ReleaseRunner, releaseCandidate } from '../release-publish.js';
import { writeValueReport } from './release-value-fixture.js';

const preparedHead = 'a'.repeat(40);

function withPreparedHead(runner: ReleaseRunner): ReleaseRunner {
  return (executable, args, options) => {
    if (executable === 'git' && args.join(' ') === 'rev-parse --verify HEAD') {
      return {
        status: 0,
        signal: null,
        stdout: `${preparedHead}\n`,
        stderr: '',
      } as ReturnType<ReleaseRunner>;
    }
    return runner(executable, args, options);
  };
}

function evaluationGate() {
  const fingerprint = currentFingerprint();
  const caseIds = evaluationRegistry().map((entry) => entry.id);
  return {
    valid: true as const,
    assurance: 'maintainer-attested-structure' as const,
    packageArtifactSha256: digest(readFileSync(candidateArtifact)),
    behaviorSha256: fingerprint.behaviorSha256,
    coverageCount: caseIds.length,
    exactArtifactCoverageCount: caseIds.length,
    inheritedBehaviorCoverageCount: 0,
    inheritedFrom: [],
    evidence: {
      exact: caseIds.map((caseId) => `codex/${caseId}`),
      inherited: [],
      infraBlocked: [],
    },
    hosts: ['codex'],
    scenarios: caseIds,
    cases: evaluationCaseFingerprints(),
    maxAgeDays: 30,
  };
}

test('release prepare rejects the disabled Host-eval risk exception before any gate runs', () => {
  const stateDirectory = temporaryDirectory();
  const acceptancePath = join(temporaryDirectory(), 'risk-acceptance.json');
  const uncoveredScenarios = Object.keys(currentFingerprint().scenarios).map(
    (scenario) => `codex/${scenario}`,
  );
  writeFileSync(
    acceptancePath,
    `${JSON.stringify({
      schemaVersion: 1,
      acceptedAt: '2026-08-26T09:00:00.000Z',
      authorizedBy: 'user',
      reason: 'Explicitly accepted known Host Eval risk for 0.6.0.',
      uncoveredScenarios,
    })}\n`,
  );
  const calls: string[][] = [];
  const runner: ReleaseRunner = (_executable, args) => {
    calls.push(args);
    return { status: 0, signal: null };
  };

  assert.throws(
    () =>
      releaseCandidate(
        [
          '--package-artifact',
          candidateArtifact,
          '--state-dir',
          stateDirectory,
          '--accept-eval-risk',
          acceptancePath,
          '--prepare-only',
        ],
        withPreparedHead(runner),
        () => {
          throw new Error('no eval gate may run for a rejected risk exception');
        },
      ),
    /risk exception is disabled/i,
  );
  assert.deepEqual(calls, []);
  assert.equal(existsSync(join(stateDirectory, 'release-state.json')), false);
});

test('release prepare fails closed without a frozen measured four-arm value report', () => {
  const stateDirectory = temporaryDirectory();
  const runner: ReleaseRunner = () => ({ status: 0, signal: null });
  const previous = process.env.HARNESS_VALUE_REPORT;
  delete process.env.HARNESS_VALUE_REPORT;
  try {
    assert.throws(
      () =>
        releaseCandidate(
          [
            '--package-artifact',
            candidateArtifact,
            '--state-dir',
            stateDirectory,
            '--prepare-only',
          ],
          withPreparedHead(runner),
          evaluationGate,
        ),
      /frozen measured four-arm value report/i,
    );
  } finally {
    if (previous !== undefined) process.env.HARNESS_VALUE_REPORT = previous;
  }
  assert.equal(existsSync(join(stateDirectory, 'release-state.json')), false);
});

test('release prepare rejects an inconclusive, proposed, or negative-transfer value report', () => {
  const stateDirectory = temporaryDirectory();
  const runner: ReleaseRunner = () => ({ status: 0, signal: null });
  const contract = loadValueContract();
  for (const overrides of [
    { result: 'inconclusive' },
    {
      contract: {
        corpusId: contract.corpus.corpusId,
        corpusDigest: contract.corpusDigest,
        evaluatorContractSha256: contract.evaluatorContractSha256,
        freezeStatus: 'proposed',
        frozenAt: null,
      },
    },
    {
      negativeTransfer: {
        baselineArm: 'current-harness',
        candidateArm: 'final-candidate',
        status: 'detected',
        cells: [],
        successRateRegression: null,
      },
    },
  ]) {
    const reportPath = writeValueReport(temporaryDirectory(), overrides as Record<string, unknown>);
    assert.throws(
      () =>
        releaseCandidate(
          [
            '--package-artifact',
            candidateArtifact,
            '--state-dir',
            stateDirectory,
            '--value-report',
            reportPath,
            '--prepare-only',
          ],
          withPreparedHead(runner),
          evaluationGate,
        ),
      /frozen measured four-arm gate/i,
    );
  }
});
