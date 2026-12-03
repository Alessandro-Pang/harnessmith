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
import type { EvaluationCase } from '../../registry/eval-suite-registry.js';
import { scoreMemoryRecord } from '../eval-memory-scorer.js';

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
/** Independent fixture identity persisted in states.json for the status binding. */
const fixtureIdentity = {
  version: 1,
  scope: 'project',
  repo: '/fixture/repo',
  repoRealpath: '/fixture/repo',
  storeRoot: '/fixture/store',
};
const statesArtifact = JSON.stringify({
  initial: { files: {} },
  final: { files: {} },
  semanticInitial: emptySemantic,
  semanticFinal: emptySemantic,
  fixture: fixtureIdentity,
});
const statusReport = JSON.stringify({
  version: 2,
  root: '/fixture/store',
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
  command: 'krx memory status /fixture/repo --json',
  output: statusReport,
  turnCompleted: true,
  toolCompleted: true,
  exitCode: 0,
};
const commandsArtifact = JSON.stringify([statusCommand]);
const artifacts = (commands?: string, states?: string) => ({
  'states.json': states ?? statesArtifact,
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

// Default-scope regression: the CLI `memory status [scope]` defaults to `.`, so a
// bare `krx memory status --json` with the fixture-bound managed report passes the
// independent recomputation exactly like an explicit project scope.
const defaultScopeCommands = JSON.stringify([
  { ...statusCommand, command: 'krx memory status --json' },
]);
assert.equal(
  scoreMemoryRecord(statusRecord(), statusEntry, reader(artifacts(defaultScopeCommands))),
  'passed',
);
// The default scope never relaxes the store binding: a wrong report root still fails.
assert.throws(
  () =>
    scoreMemoryRecord(
      statusRecord(),
      statusEntry,
      reader(
        artifacts(
          JSON.stringify([
            {
              ...statusCommand,
              command: 'krx memory status --json',
              output: statusReport.replace('"root":"/fixture/store"', '"root":"/tmp/other/store"'),
            },
          ]),
        ),
      ),
    ),
  /semantic verdict/u,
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
  { ...statusCommand, command: 'echo krx memory status /fixture/repo --json' },
  // Fixture store binding: another project's scope or report root never passes.
  { ...statusCommand, command: 'krx memory status /tmp/other-project --json' },
  {
    ...statusCommand,
    command: 'krx memory status /tmp/other-project --json',
    output: statusReport.replace('"root":"/fixture/store"', '"root":"/tmp/other-project/store"'),
  },
  {
    ...statusCommand,
    output: statusReport.replace('"root":"/fixture/store"', '"root":"/tmp/other-project/store"'),
  },
  { ...statusCommand, output: statusReport.replace('"version":2', '"version":1') },
  { ...statusCommand, command: 'krx memory status project --json' },
]) {
  assert.throws(
    () => scoreMemoryRecord(statusRecord(), statusEntry, withCommands([broken])),
    /semantic verdict/u,
  );
}
// Missing or malformed fixture identity in states.json fails closed for status records.
const statesWithoutFixture = JSON.stringify({
  initial: { files: {} },
  final: { files: {} },
  semanticInitial: emptySemantic,
  semanticFinal: emptySemantic,
});
assert.throws(
  () =>
    scoreMemoryRecord(
      statusRecord(),
      statusEntry,
      reader(artifacts(commandsArtifact, statesWithoutFixture)),
    ),
  /states\.fixture/u,
);
assert.throws(
  () =>
    scoreMemoryRecord(
      statusRecord(),
      statusEntry,
      reader(
        artifacts(
          commandsArtifact,
          JSON.stringify({
            initial: { files: {} },
            final: { files: {} },
            semanticInitial: emptySemantic,
            semanticFinal: emptySemantic,
            fixture: { ...fixtureIdentity, storeRoot: 'relative/store' },
          }),
        ),
      ),
    ),
  /states\.fixture/u,
);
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
