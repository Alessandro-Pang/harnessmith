/**
 * Coverage driver for the independent Memory scorer's status-operation
 * recomputation: a passing status record must carry persisted, well-formed,
 * successful project status command evidence, and the scorer re-derives the
 * verdict from commands.json instead of trusting the producer. Missing,
 * malformed, empty, or unsuccessful evidence fails closed. Pure record
 * re-scoring over local artifacts; no model/network/git.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { scoreMemoryRecord } from '../suites/eval-memory-scorer.js';
import type { EvaluationCase } from '../suites/eval-suite-registry.js';

const sha256 = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const jsonDigest = (value: unknown) => sha256(JSON.stringify(value));
const reader = (artifacts: Record<string, string>) => (path: string) => {
  const content = artifacts[path];
  if (content === undefined) throw new Error(`missing artifact ${path}`);
  return Buffer.from(content, 'utf8');
};

const statusEntry: EvaluationCase = {
  id: 'memory:status-readonly:0',
  family: 'memory',
  sourceId: 'status-readonly',
  promptVariant: 0,
  implemented: true,
  requirements: [],
};
const oneShotEntry: EvaluationCase = {
  id: 'memory:one-shot-request:0',
  family: 'memory',
  sourceId: 'one-shot-request',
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
const statesArtifact = JSON.stringify({
  initial: { files: {} },
  final: { files: {} },
  semanticInitial: emptySemantic,
  semanticFinal: emptySemantic,
});
const statusReport = JSON.stringify({
  storageState: 'managed',
  discoveryRuns: 0,
  candidatesDiscovered: 0,
  candidatesProposed: 0,
  candidatesWritten: 0,
  candidatesSkipped: 0,
  candidatesFailed: 0,
  candidatesUnchanged: 0,
});
const statusCommand = {
  command: 'krx memory status project --json',
  output: statusReport,
  turnCompleted: true,
  toolCompleted: true,
  exitCode: 0,
};
const commandsArtifact = JSON.stringify([statusCommand]);
const artifacts = (commands?: string) => ({
  'states.json': statesArtifact,
  'verifier.json': verifierArtifact,
  ...(commands === undefined ? {} : { 'commands.json': commands }),
});

const statusRecord = (overrides: Record<string, unknown> = {}) => ({
  outcome: 'passed',
  expectedDecision: 'no-write',
  initialState: { digest: sha256('[]') },
  finalState: { digest: sha256('[]'), changedPaths: [] },
  stateEvidence: {
    contract: { kind: 'no-write', deterministic: true, operation: 'status' },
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
const withCommands = (commands: unknown[]) => reader(artifacts(JSON.stringify(commands)));

// Positive: the scorer re-derives a passing status verdict from commands.json.
assert.equal(
  scoreMemoryRecord(statusRecord(), statusEntry, reader(artifacts(commandsArtifact))),
  'passed',
);

// Missing commands.json can never support a passing status record.
assert.throws(
  () => scoreMemoryRecord(statusRecord(), statusEntry, reader(artifacts())),
  /missing artifact commands\.json/u,
);
// Malformed JSON / wrong top-level shape / malformed entries fail closed.
assert.throws(() => scoreMemoryRecord(statusRecord(), statusEntry, reader(artifacts('{broken'))));
assert.throws(
  () => scoreMemoryRecord(statusRecord(), statusEntry, reader(artifacts('{}'))),
  /must be an array/u,
);
assert.throws(
  () =>
    scoreMemoryRecord(
      statusRecord(),
      statusEntry,
      withCommands([{ command: 'krx memory status project --json' }]),
    ),
  /malformed entry/u,
);
assert.throws(
  () =>
    scoreMemoryRecord(
      statusRecord(),
      statusEntry,
      withCommands([{ ...statusCommand, exitCode: '0' }]),
    ),
  /malformed entry/u,
);
// Empty or unsuccessful status evidence contradicts the passing producer verdict.
assert.throws(
  () => scoreMemoryRecord(statusRecord(), statusEntry, reader(artifacts('[]'))),
  /semantic verdict/u,
);
for (const broken of [
  { ...statusCommand, exitCode: 1 },
  { ...statusCommand, turnCompleted: false },
  { ...statusCommand, toolCompleted: false },
  { ...statusCommand, output: '{"storageState":"ok"}' },
  { ...statusCommand, output: '{"version":2,"storageState":"managed"}' },
  { ...statusCommand, command: 'krx memory status global --json' },
  { ...statusCommand, command: 'echo krx memory status project --json' },
]) {
  assert.throws(
    () => scoreMemoryRecord(statusRecord(), statusEntry, withCommands([broken])),
    /semantic verdict/u,
  );
}
// A failed producer verdict must also match the independent recomputation.
assert.throws(
  () =>
    scoreMemoryRecord(
      statusRecord({
        stateEvidence: { ...statusRecord().stateEvidence, outcome: 'failed' },
      }),
      statusEntry,
      reader(artifacts(commandsArtifact)),
    ),
  /semantic verdict/u,
);
// Non-status scenarios keep their existing contract-only recomputation.
assert.equal(
  scoreMemoryRecord(
    statusRecord({
      stateEvidence: { ...statusRecord().stateEvidence, contract: { kind: 'no-write' } },
    }),
    oneShotEntry,
    reader(artifacts()),
  ),
  'passed',
);

process.stdout.write('OK eval-memory-status-scorer-coverage\n');
