/**
 * Coverage driver for the independent behavior/memory case scorers
 * (eval-case-scorer and eval-memory-scorer): re-scoring and every fail-closed
 * rejection branch. Pure record re-scoring over local artifacts; no
 * model/network/git. The reasoning scorer has its own driver
 * (eval-reasoning-scorer-coverage-driver.ts).
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import type { EvaluationCase } from '../../registry/eval-suite-registry.js';
import { scoreCaseRecord } from '../eval-case-scorer.js';
import { scoreMemoryRecord } from '../eval-memory-scorer.js';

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
