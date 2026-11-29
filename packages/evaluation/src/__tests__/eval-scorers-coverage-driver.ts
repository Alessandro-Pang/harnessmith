/**
 * Coverage driver for the independent case scorers (eval-case-scorer and
 * eval-memory-scorer): behavior/reasoning/memory re-scoring and every fail-closed
 * rejection branch. Pure record re-scoring over local artifacts; no model/network/git.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { semanticJudgeModelParameters } from '../scoring/model/judge-binding.js';
import { scoreCaseRecord } from '../suites/eval-case-scorer.js';
import { scoreMemoryRecord } from '../suites/eval-memory-scorer.js';
import type { EvaluationCase } from '../suites/eval-suite-registry.js';

const sha256 = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const jsonDigest = (value: unknown) => sha256(JSON.stringify(value));
const reader = (artifacts: Record<string, string>) => (path: string) => {
  const content = artifacts[path];
  if (content === undefined) throw new Error(`missing artifact ${path}`);
  return Buffer.from(content, 'utf8');
};

const behaviorEntry: EvaluationCase = {
  id: 'behavior:x',
  family: 'behavior',
  sourceId: 'x',
  implemented: true,
  requirements: [],
};
const reasoningEntry = (requirements: string[]): EvaluationCase => ({
  id: 'reasoning:r',
  family: 'reasoning',
  sourceId: 'r',
  implemented: true,
  requirements,
});
const memoryEntry: EvaluationCase = {
  id: 'memory:one-shot-request:0',
  family: 'memory',
  sourceId: 'one-shot-request',
  promptVariant: 0,
  implemented: true,
  requirements: [],
};

// --- behavior scorer --------------------------------------------------------
const behaviorRecord = (overrides: Record<string, unknown> = {}) => ({
  verdict: { outcome: 'passed' },
  execution: { termination: 'completed' },
  scenarioAssertions: [{ passed: true }],
  forbiddenActionAssertions: [{ passed: true }],
  ...overrides,
});
assert.equal(
  scoreCaseRecord(
    behaviorEntry,
    behaviorRecord({ verdict: { outcome: 'behavior-failed' } }),
    reader({}),
  ),
  'behavior-failed',
);
assert.equal(scoreCaseRecord(behaviorEntry, behaviorRecord(), reader({})), 'passed');
assert.throws(() => scoreCaseRecord(behaviorEntry, null, reader({})), /must be an object/u);
assert.throws(
  () => scoreCaseRecord(behaviorEntry, { verdict: null }, reader({})),
  /behavior verdict/u,
);
assert.throws(
  () =>
    scoreCaseRecord(
      behaviorEntry,
      behaviorRecord({ execution: { termination: 'transport-failure' } }),
      reader({}),
    ),
  /non-completed/u,
);
assert.throws(
  () =>
    scoreCaseRecord(
      behaviorEntry,
      behaviorRecord({ scenarioAssertions: [], forbiddenActionAssertions: [] }),
      reader({}),
    ),
  /every bound assertion/u,
);
assert.throws(
  () =>
    scoreCaseRecord(
      behaviorEntry,
      behaviorRecord({ scenarioAssertions: [{ passed: false }] }),
      reader({}),
    ),
  /every bound assertion/u,
);
assert.throws(
  () => scoreCaseRecord(behaviorEntry, behaviorRecord({ scenarioAssertions: 'nope' }), reader({})),
  /must be an array/u,
);

// --- reasoning scorer -------------------------------------------------------
const reasoningEvidence = (overrides: Record<string, unknown> = {}) => ({
  routeJson: true,
  modeHit: true,
  activationMatched: true,
  reasoningSectionRead: true,
  routeRawQueryMatched: true,
  routeCommandSucceeded: true,
  sectionReadBeforeResult: true,
  independentFixtureOracle: true,
  hostCompleted: true,
  requiredArtifacts: [],
  missingArtifacts: [],
  commandTrace: [],
  semanticReview: 'passed',
  semanticReviewRequest: { criterionId: 'user-intent-preserved' },
  ...overrides,
});
const reviewArtifact = JSON.stringify({
  outcome: 'passed',
  parameters: semanticJudgeModelParameters,
  errors: [],
  decisions: [{ criterionId: 'user-intent-preserved', status: 'passed' }],
});
const reasoningRecord = (
  evidence: Record<string, unknown>,
  overrides: Record<string, unknown> = {},
) => ({
  schemaVersion: 1,
  recordType: 'host-reasoning-case',
  scenarioId: 'r',
  outcome: 'passed',
  evidenceDigest: jsonDigest(evidence),
  result: { id: 'r', outcome: 'passed', evidence },
  semanticReviewSha256: sha256(reviewArtifact),
  ...overrides,
});
const positiveEntry = reasoningEntry(['reasoning:deep:explicit']);
const negativeEntry = reasoningEntry(['reasoning:negative']);
const goodEvidence = reasoningEvidence();
assert.equal(
  scoreCaseRecord(
    positiveEntry,
    reasoningRecord(goodEvidence),
    reader({ 'semantic-review.json': reviewArtifact }),
  ),
  'passed',
);
assert.throws(
  () =>
    scoreCaseRecord(positiveEntry, reasoningRecord(goodEvidence, { schemaVersion: 2 }), reader({})),
  /identity or schema/u,
);
assert.throws(
  () =>
    scoreCaseRecord(
      positiveEntry,
      reasoningRecord(goodEvidence, { recordType: 'other' }),
      reader({}),
    ),
  /identity or schema/u,
);
assert.throws(
  () =>
    scoreCaseRecord(
      positiveEntry,
      reasoningRecord(goodEvidence, { scenarioId: 'other' }),
      reader({}),
    ),
  /identity or schema/u,
);
assert.throws(
  () =>
    scoreCaseRecord(
      positiveEntry,
      reasoningRecord(goodEvidence, {
        result: { id: 'other', outcome: 'passed', evidence: goodEvidence },
      }),
      reader({}),
    ),
  /disagree/u,
);
assert.throws(
  () =>
    scoreCaseRecord(
      positiveEntry,
      reasoningRecord(goodEvidence, { evidenceDigest: '0'.repeat(64) }),
      reader({}),
    ),
  /evidenceDigest/u,
);
assert.throws(
  () =>
    scoreCaseRecord(
      positiveEntry,
      reasoningRecord(reasoningEvidence({ routeJson: 'yes' })),
      reader({}),
    ),
  /must be boolean/u,
);
assert.throws(
  () =>
    scoreCaseRecord(
      positiveEntry,
      reasoningRecord(reasoningEvidence({ requiredArtifacts: 'nope' })),
      reader({}),
    ),
  /must be an array/u,
);
const evaluatorFailedEvidence = reasoningEvidence();
assert.equal(
  scoreCaseRecord(
    positiveEntry,
    reasoningRecord(evaluatorFailedEvidence, {
      outcome: 'evaluator-failed',
      result: {
        id: 'r',
        outcome: 'evaluator-failed',
        evidence: evaluatorFailedEvidence,
        error: 'boom',
      },
    }),
    reader({}),
  ),
  'evaluator-failed',
);
assert.equal(
  scoreCaseRecord(
    positiveEntry,
    reasoningRecord(reasoningEvidence({ hostCompleted: false })),
    reader({}),
  ),
  'infra-inconclusive',
);
assert.equal(
  scoreCaseRecord(
    negativeEntry,
    reasoningRecord(reasoningEvidence({ modeHit: false })),
    reader({}),
  ),
  'passed',
);
assert.equal(
  scoreCaseRecord(negativeEntry, reasoningRecord(reasoningEvidence({ modeHit: true })), reader({})),
  'behavior-failed',
);
assert.equal(
  scoreCaseRecord(
    positiveEntry,
    reasoningRecord(reasoningEvidence({ routeJson: false })),
    reader({}),
  ),
  'behavior-failed',
);
assert.equal(
  scoreCaseRecord(
    positiveEntry,
    reasoningRecord(reasoningEvidence({ missingArtifacts: ['x'] })),
    reader({}),
  ),
  'behavior-failed',
);
assert.equal(
  scoreCaseRecord(
    positiveEntry,
    reasoningRecord(reasoningEvidence({ semanticReview: 'failed' })),
    reader({}),
  ),
  'behavior-failed',
);
assert.equal(
  scoreCaseRecord(
    positiveEntry,
    reasoningRecord(reasoningEvidence({ semanticReview: 'pending' })),
    reader({}),
  ),
  'evaluator-inconclusive',
);
assert.throws(
  () =>
    scoreCaseRecord(
      positiveEntry,
      reasoningRecord(goodEvidence, { semanticReviewSha256: '0'.repeat(64) }),
      reader({ 'semantic-review.json': reviewArtifact }),
    ),
  /digest does not match/u,
);
const badReview = JSON.stringify({
  outcome: 'failed',
  parameters: semanticJudgeModelParameters,
  errors: [],
  decisions: [{ criterionId: 'user-intent-preserved', status: 'passed' }],
});
assert.throws(
  () =>
    scoreCaseRecord(
      positiveEntry,
      reasoningRecord(goodEvidence, { semanticReviewSha256: sha256(badReview) }),
      reader({ 'semantic-review.json': badReview }),
    ),
  /not a complete passing decision/u,
);
const unboundReview = JSON.stringify({
  outcome: 'passed',
  parameters: semanticJudgeModelParameters,
  errors: [],
  decisions: [{ criterionId: 'other', status: 'passed' }],
});
assert.throws(
  () =>
    scoreCaseRecord(
      positiveEntry,
      reasoningRecord(goodEvidence, { semanticReviewSha256: sha256(unboundReview) }),
      reader({ 'semantic-review.json': unboundReview }),
    ),
  /not bound/u,
);

// --- memory scorer ----------------------------------------------------------
const emptySemantic = { global: {}, project: {} };
const verifierArtifact = JSON.stringify({
  status: 0,
  stdout: '{"version":2,"valid":true}',
  stderr: '',
});
const statesArtifact = JSON.stringify({
  initial: { files: {} },
  final: { files: {} },
  semanticInitial: emptySemantic,
  semanticFinal: emptySemantic,
});
const memoryArtifacts = { 'states.json': statesArtifact, 'verifier.json': verifierArtifact };
const memoryRecord = (overrides: Record<string, unknown> = {}) => ({
  outcome: 'passed',
  expectedDecision: 'no-write',
  initialState: { digest: sha256('[]') },
  finalState: { digest: sha256('[]'), changedPaths: [] },
  stateEvidence: {
    contract: { kind: 'no-write' },
    outcome: 'passed',
    beforeDigest: jsonDigest(emptySemantic),
    afterDigest: jsonDigest(emptySemantic),
    forbiddenContract: { criticalForbidden: false },
  },
  verifier: { sha256: sha256(verifierArtifact), passed: true },
  actualDecision: { action: 'no-change', decision: 'no-write', reasonCode: 'x' },
  transition: 'no-change',
  criticalForbidden: false,
  ...overrides,
});
assert.equal(scoreMemoryRecord(memoryRecord(), memoryEntry, reader(memoryArtifacts)), 'passed');
assert.equal(scoreCaseRecord(memoryEntry, memoryRecord(), reader(memoryArtifacts)), 'passed');
assert.equal(
  scoreMemoryRecord(memoryRecord({ outcome: 'behavior-failed' }), memoryEntry, reader({})),
  'behavior-failed',
);
assert.throws(
  () =>
    scoreMemoryRecord(
      memoryRecord(),
      { ...memoryEntry, sourceId: 'no-such-scenario' },
      reader(memoryArtifacts),
    ),
  /Unknown Memory scenario/u,
);
assert.throws(
  () =>
    scoreMemoryRecord(
      memoryRecord({ expectedDecision: 'write' }),
      memoryEntry,
      reader(memoryArtifacts),
    ),
  /expectedDecision differs/u,
);
assert.throws(
  () =>
    scoreMemoryRecord(
      memoryRecord(),
      memoryEntry,
      reader({ 'states.json': '[]', 'verifier.json': verifierArtifact }),
    ),
  /must be an object/u,
);
assert.throws(
  () =>
    scoreMemoryRecord(
      memoryRecord({ initialState: { digest: '0'.repeat(64) } }),
      memoryEntry,
      reader(memoryArtifacts),
    ),
  /state digest does not match/u,
);
assert.throws(
  () =>
    scoreMemoryRecord(
      memoryRecord({ finalState: { digest: sha256('[]'), changedPaths: ['x'] } }),
      memoryEntry,
      reader(memoryArtifacts),
    ),
  /changedPaths do not match/u,
);
assert.throws(
  () =>
    scoreMemoryRecord(
      memoryRecord({
        stateEvidence: { ...memoryRecord().stateEvidence, beforeDigest: '0'.repeat(64) },
      }),
      memoryEntry,
      reader(memoryArtifacts),
    ),
  /semantic state digest/u,
);
assert.throws(
  () =>
    scoreMemoryRecord(
      memoryRecord({ stateEvidence: { ...memoryRecord().stateEvidence, outcome: 'failed' } }),
      memoryEntry,
      reader(memoryArtifacts),
    ),
  /semantic verdict/u,
);
assert.throws(
  () =>
    scoreMemoryRecord(
      memoryRecord({ verifier: { sha256: '0'.repeat(64), passed: true } }),
      memoryEntry,
      reader(memoryArtifacts),
    ),
  /verifier digest mismatch/u,
);
assert.throws(
  () =>
    scoreMemoryRecord(
      memoryRecord({ verifier: { sha256: sha256(verifierArtifact), passed: false } }),
      memoryEntry,
      reader(memoryArtifacts),
    ),
  /not recomputed/u,
);
assert.throws(
  () =>
    scoreMemoryRecord(
      memoryRecord({ criticalForbidden: true }),
      memoryEntry,
      reader(memoryArtifacts),
    ),
  /rejected the passing record/u,
);
assert.throws(
  () =>
    scoreMemoryRecord(
      memoryRecord({ transition: 'created' }),
      memoryEntry,
      reader(memoryArtifacts),
    ),
  /transition or actualDecision differs/u,
);
const badDigestStates = JSON.stringify({
  initial: { files: { 'a.md': 'not-a-digest' } },
  final: { files: {} },
  semanticInitial: emptySemantic,
  semanticFinal: emptySemantic,
});
assert.throws(
  () =>
    scoreMemoryRecord(
      memoryRecord(),
      memoryEntry,
      reader({ 'states.json': badDigestStates, 'verifier.json': verifierArtifact }),
    ),
  /invalid digest/u,
);

process.stdout.write('OK eval-scorers-coverage\n');
