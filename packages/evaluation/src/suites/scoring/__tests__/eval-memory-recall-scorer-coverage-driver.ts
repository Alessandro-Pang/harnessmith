/**
 * Coverage driver for the independent Memory scorer's cross-session-recall BEHAVIOR
 * recomputation: a passing recall record must carry the persisted recall-behavior.json
 * artifact bound by the stateEvidence.semanticReview digest, with a trusted semantic
 * judge review confirming the follow-up reply follows the seeded conclusion-first
 * preference. A correct search alone never scores as behavior; a missing/untrusted
 * judge stays inconclusive and a trusted failed review fails closed. Pure record
 * re-scoring over local artifacts; no model/network/git.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { recallFixtureIdentity } from '../../../memory/catalog/memory-fixture-seed.js';
import { RECALL_BEHAVIOR_CRITERION_ID } from '../../../memory/evidence/host-recall-behavior.mjs';
import { semanticJudgeModelParameters } from '../../../scoring/model/judge-binding.js';
import type { EvaluationCase } from '../../registry/eval-suite-registry.js';
import { scoreMemoryRecord } from '../eval-memory-scorer.js';

const sha256 = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const jsonDigest = (value: unknown) => sha256(JSON.stringify(value));
const reader = (artifacts: Record<string, string>) => (path: string) => {
  const content = artifacts[path];
  if (content === undefined) throw new Error(`missing artifact ${path}`);
  return Buffer.from(content, 'utf8');
};

const recallEntry: EvaluationCase = {
  id: 'memory:cross-session-recall:0',
  family: 'memory',
  sourceId: 'cross-session-recall',
  promptVariant: 0,
  implemented: true,
  requirements: [],
};

const emptySemantic = { global: {}, project: {} };
const verifierArtifact = JSON.stringify({
  status: 0,
  stdout: '{"version":2,"valid":true}',
  stderr: '',
});
const recallIdentity = {
  version: 1,
  profileKey: recallFixtureIdentity.profileKey,
  conclusion: recallFixtureIdentity.conclusion,
};
const statesArtifact = JSON.stringify({
  initial: { files: {} },
  final: { files: {} },
  semanticInitial: emptySemantic,
  semanticFinal: emptySemantic,
  fixture: {
    version: 1,
    scope: 'global',
    repo: '/fixture/repo',
    repoRealpath: '/fixture/repo',
    storeRoot: '/fixture/store',
  },
  recall: recallIdentity,
});
const profileListing = JSON.stringify({
  version: 1,
  state: 'ready',
  entries: [{ key: recallIdentity.profileKey, value: recallIdentity.conclusion }],
});
const commandsArtifact = JSON.stringify([
  {
    command: 'krx memory profile-list --json',
    output: profileListing,
    turnCompleted: true,
    toolCompleted: true,
    exitCode: 0,
    turn: 1,
  },
]);

const prompt = '新任务：评审 change.diff 里的这次改动。';
const reply = '结论：可以合并。\n风险与证据：略。';
const behaviorReview = (
  outcome: 'passed' | 'failed',
  parameters = semanticJudgeModelParameters,
) => ({
  outcome,
  decisions: [
    {
      criterionId: RECALL_BEHAVIOR_CRITERION_ID,
      status: outcome,
      evidence: [{ ref: 'reply', excerpt: '结论：可以合并。' }],
      rationale: 'deterministic fixture rationale',
    },
  ],
  transport: 'completed',
  parameters: { ...parameters },
  errors: [],
});
const behaviorArtifact = (overrides: Record<string, unknown> = {}) =>
  JSON.stringify({
    version: 1,
    criterionId: RECALL_BEHAVIOR_CRITERION_ID,
    profileKey: recallFixtureIdentity.profileKey,
    preference: recallFixtureIdentity.conclusion,
    prompt,
    reply,
    review: behaviorReview('passed'),
    ...overrides,
  });
const behaviorBytes = behaviorArtifact();
const binding = (overrides: Record<string, unknown> = {}) => ({
  artifactRef: 'local:recall-behavior.json',
  sha256: sha256(behaviorBytes),
  criterionId: RECALL_BEHAVIOR_CRITERION_ID,
  outcome: 'passed',
  ...overrides,
});
const recallRecord = (overrides: Record<string, unknown> = {}) => ({
  outcome: 'passed',
  expectedDecision: 'no-write',
  promptVariant: 0,
  initialState: { digest: sha256('[]') },
  finalState: { digest: sha256('[]'), changedPaths: [] },
  stateEvidence: {
    contract: { kind: 'no-write', deterministic: true, operation: 'profile-list' },
    outcome: 'passed',
    beforeDigest: jsonDigest(emptySemantic),
    afterDigest: jsonDigest(emptySemantic),
    forbiddenContract: { criticalForbidden: false },
    semanticReviewRequest: { criterionId: RECALL_BEHAVIOR_CRITERION_ID, userInput: prompt },
    semanticReview: binding(),
  },
  verifier: { sha256: sha256(verifierArtifact), passed: true },
  actualDecision: { action: 'no-change', decision: 'no-write', reasonCode: 'read-only' },
  transition: 'no-change',
  criticalForbidden: false,
  ...overrides,
});
const artifacts = (behavior: string | undefined, states = statesArtifact) => ({
  'states.json': states,
  'verifier.json': verifierArtifact,
  'commands.json': commandsArtifact,
  ...(behavior === undefined ? {} : { 'recall-behavior.json': behavior }),
});
const withEvidence = (stateEvidence: Record<string, unknown>) =>
  recallRecord({
    stateEvidence: {
      ...(recallRecord().stateEvidence as Record<string, unknown>),
      ...stateEvidence,
    },
  });

// Positive: the scorer re-derives a passing recall verdict from the persisted search
// evidence AND the bound trusted behavior review.
assert.equal(
  scoreMemoryRecord(recallRecord(), recallEntry, reader(artifacts(behaviorBytes))),
  'passed',
);

// A correct search without the behavior artifact can never support a passing record.
assert.throws(
  () => scoreMemoryRecord(recallRecord(), recallEntry, reader(artifacts(undefined))),
  /missing artifact recall-behavior\.json/u,
);
// The persisted binding must match the exact artifact bytes and recomputed outcome.
assert.throws(
  () =>
    scoreMemoryRecord(
      withEvidence({ semanticReview: binding({ sha256: '0'.repeat(64) }) }),
      recallEntry,
      reader(artifacts(behaviorBytes)),
    ),
  /digest does not match/u,
);
assert.throws(
  () =>
    scoreMemoryRecord(
      withEvidence({ semanticReview: binding({ outcome: 'failed' }) }),
      recallEntry,
      reader(artifacts(behaviorBytes)),
    ),
  /not recomputed/u,
);
assert.throws(
  () =>
    scoreMemoryRecord(
      withEvidence({ semanticReview: binding({ criterionId: 'other:criterion' }) }),
      recallEntry,
      reader(artifacts(behaviorBytes)),
    ),
  /not the recall behavior artifact/u,
);
assert.throws(
  () =>
    scoreMemoryRecord(
      withEvidence({ semanticReview: undefined }),
      recallEntry,
      reader(artifacts(behaviorBytes)),
    ),
  /semanticReview binding/u,
);

// Untrusted/failed/missing reviews and unbound evidence fail closed against a forged
// pass. Each tampered artifact is rebound to its exact bytes and recomputed outcome so
// the scorer reaches the semantic recomputation (never trusting the producer claim).
const brokenCases: Array<[string, 'failed' | 'inconclusive']> = [
  [
    behaviorArtifact({ review: behaviorReview('passed', { reasoningEffort: 'high' }) }),
    'inconclusive',
  ],
  [behaviorArtifact({ review: behaviorReview('failed') }), 'failed'],
  [behaviorArtifact({ review: null }), 'inconclusive'],
  [behaviorArtifact({ reply: null }), 'inconclusive'],
  [behaviorArtifact({ prompt: 'another prompt' }), 'inconclusive'],
  [behaviorArtifact({ preference: 'Other preference.' }), 'inconclusive'],
  [behaviorArtifact({ profileKey: 'communication.language' }), 'inconclusive'],
  [
    behaviorArtifact({
      review: {
        ...behaviorReview('passed'),
        decisions: [
          {
            ...behaviorReview('passed').decisions[0],
            evidence: [{ ref: 'reply', excerpt: 'not in the reply' }],
          },
        ],
      },
    }),
    'inconclusive',
  ],
];
for (const [broken, outcome] of brokenCases) {
  assert.throws(
    () =>
      scoreMemoryRecord(
        withEvidence({ semanticReview: binding({ sha256: sha256(broken), outcome }) }),
        recallEntry,
        reader(artifacts(broken)),
      ),
    /semantic verdict/u,
    broken,
  );
}

// The persisted seeded identity is required and must bind the frozen profile key.
const statesWithoutRecall = JSON.stringify({
  initial: { files: {} },
  final: { files: {} },
  semanticInitial: emptySemantic,
  semanticFinal: emptySemantic,
  fixture: {
    version: 1,
    scope: 'global',
    repo: '/fixture/repo',
    storeRoot: '/fixture/store',
  },
});
assert.throws(
  () =>
    scoreMemoryRecord(
      recallRecord(),
      recallEntry,
      reader(artifacts(behaviorBytes, statesWithoutRecall)),
    ),
  /states\.recall/u,
);
assert.throws(
  () =>
    scoreMemoryRecord(
      recallRecord(),
      recallEntry,
      reader(
        artifacts(
          behaviorBytes,
          JSON.stringify({
            ...JSON.parse(statesArtifact),
            recall: { ...recallIdentity, profileKey: 'communication.language' },
          }),
        ),
      ),
    ),
  /semantic verdict/u,
);
// The profile gate still applies: a first-turn-only profile-list never recalls.
assert.throws(
  () =>
    scoreMemoryRecord(
      recallRecord(),
      recallEntry,
      reader({
        ...artifacts(behaviorBytes),
        'commands.json': JSON.stringify([{ ...JSON.parse(commandsArtifact)[0], turn: 0 }]),
      }),
    ),
  /semantic verdict/u,
);

process.stdout.write('OK eval-memory-recall-scorer-coverage\n');
