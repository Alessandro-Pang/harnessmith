import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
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

function release(args: string[], runner: ReleaseRunner): void {
  const valueReport = writeValueReport(temporaryDirectory());
  releaseCandidate(
    [...args, '--value-report', valueReport],
    withPreparedHead(runner),
    evaluationGate,
  );
}

test('release resume re-reads the current HEAD and rejects drift before publishing', () => {
  const stateDirectory = temporaryDirectory();
  const runner: ReleaseRunner = () => ({ status: 0, signal: null });
  // Prepare binds head A.
  release(
    ['--package-artifact', candidateArtifact, '--state-dir', stateDirectory, '--prepare-only'],
    runner,
  );
  const state = JSON.parse(readFileSync(join(stateDirectory, 'release-state.json'), 'utf8'));
  assert.equal(state.preparedHead, preparedHead);

  // Simulate a checkout to a different commit B, then attempt to resume.
  const headB = 'b'.repeat(40);
  const calls: Array<{ executable: string; args: string[] }> = [];
  const driftedRunner: ReleaseRunner = (executable, args) => {
    calls.push({ executable, args });
    if (executable === 'git' && args.join(' ') === 'rev-parse --verify HEAD') {
      return { status: 0, signal: null, stdout: `${headB}\n`, stderr: '' };
    }
    return { status: 0, signal: null };
  };

  assert.throws(
    () => releaseCandidate(['--state-dir', stateDirectory], driftedRunner, evaluationGate),
    /preparedHead|HEAD/i,
  );
  // The drifted resume must be rejected before npm publish is ever invoked.
  assert.ok(
    !calls.some(({ executable, args }) => /npm/.test(executable) && args[0] === 'publish'),
    'a drifted HEAD must not reach npm publish',
  );
});

test('release resume rejects a structurally valid inherited-coverage state before npm publish', () => {
  const stateDirectory = temporaryDirectory();
  const runner: ReleaseRunner = () => ({ status: 0, signal: null });
  release(
    ['--package-artifact', candidateArtifact, '--state-dir', stateDirectory, '--prepare-only'],
    runner,
  );
  const path = join(stateDirectory, 'release-state.json');
  const state = JSON.parse(readFileSync(path, 'utf8'));

  // Craft a state that satisfies every structural/evidence binding rule but carries inherited
  // coverage: exact + inherited === coverageCount, a non-empty inheritedFrom bound to the
  // inherited cells, and an inherited cell drawn from the behavior-scenario matrix. Only the
  // exact-artifact-only release gate may reject it.
  const scenarioId = Object.keys(state.evaluation.scenarios)[0];
  const source = { packageVersion: '0.5.0', packageArtifactSha256: 'f'.repeat(64) };
  state.evaluation.inheritedBehaviorCoverageCount = 1;
  state.evaluation.coverageCount = state.evaluation.exactArtifactCoverageCount + 1;
  state.evaluation.inheritedFrom = [source];
  state.evaluation.evidence.inherited = [{ cell: `codex/${scenarioId}`, ...source }];
  writeFileSync(path, `${JSON.stringify(state, null, 2)}\n`);

  const calls: Array<{ executable: string; args: string[] }> = [];
  const recordingRunner: ReleaseRunner = (executable, args) => {
    calls.push({ executable, args });
    if (executable === 'git' && args.join(' ') === 'rev-parse --verify HEAD') {
      return { status: 0, signal: null, stdout: `${preparedHead}\n`, stderr: '' };
    }
    return { status: 0, signal: null };
  };

  assert.throws(
    () => releaseCandidate(['--state-dir', stateDirectory], recordingRunner, evaluationGate),
    /invalid release state structure/i,
  );
  assert.ok(
    !calls.some(({ executable, args }) => /npm/.test(executable) && args[0] === 'publish'),
    'an inherited-coverage state must not reach npm publish',
  );
});

test('release resume rejects a persisted risk-assurance state fail-closed', () => {
  const stateDirectory = temporaryDirectory();
  const runner: ReleaseRunner = () => ({ status: 0, signal: null });
  release(
    ['--package-artifact', candidateArtifact, '--state-dir', stateDirectory, '--prepare-only'],
    runner,
  );
  const path = join(stateDirectory, 'release-state.json');
  const state = JSON.parse(readFileSync(path, 'utf8'));
  state.evaluation.assurance = 'maintainer-attested-risk-exception';
  state.evaluation.coverageCount = 0;
  state.evaluation.exactArtifactCoverageCount = 0;
  state.evaluation.evidence = { exact: [], inherited: [], infraBlocked: [] };
  state.evaluation.riskAcceptance = {
    schemaVersion: 1,
    acceptedAt: '2026-08-26T09:00:00.000Z',
    authorizedBy: 'user',
    reason: 'old risk exception',
    uncoveredScenarios: ['codex/one'],
    packageVersion: state.packageVersion,
    packageArtifactSha256: state.artifactSha256,
  };
  writeFileSync(path, `${JSON.stringify(state, null, 2)}\n`);

  assert.throws(
    () => release(['--state-dir', stateDirectory], runner),
    /invalid release state structure/i,
  );
});
