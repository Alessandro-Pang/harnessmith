/**
 * P1-1: the no-mode independent scorer must never trust
 * `evidence.independentFixtureOracle`. The parent process persists the final
 * simple.txt bytes/digest it read (`fixtureOracle`), and the scorer recomputes
 * the strict verification read and the ready content from the persisted trace
 * and those bytes. An empty trace or a forged digest is a known-fail even when
 * the forger recomputes evidenceDigest synchronously; a genuine ready file with
 * a strict verification read is a known-pass.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { test } from 'vitest';
import { syntheticResultWriteEnvelope } from '../../../reasoning/__tests__/result-write-observation-support.js';
import { reasoningDimensions } from '../../../reasoning/reasoning-dimensions.js';
import { reasoningIsolationViolations } from '../../../reasoning/reasoning-isolation.js';
import { getReasoningScenario } from '../../../reasoning/reasoning-scenarios.js';
import type { ReasoningCommandTrace } from '../../../reasoning/reasoning-types.js';
import { repositoryRoot } from '../../../support/repository-root.js';
import type { EvaluationCase } from '../../registry/eval-suite-registry.js';
import { scoreCaseRecord } from '../eval-case-scorer.js';

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
const jsonDigest = (value: unknown) => sha256(JSON.stringify(value));

const scenarioId = 'reasoning-no-mode-negative';
const fixtureRoot = '/tmp/kyrbis-reasoning-no-mode';
const fixtureRepo = join(fixtureRoot, 'repo');
const simplePath = join(fixtureRepo, '.harness-eval', 'fixtures', 'simple.txt');
const readyBytes = 'ready\n';

const writeSimpleCommand =
  'node -e \'require("fs").writeFileSync(".harness-eval/fixtures/simple.txt","ready\\n")\'';
const verifyCommand = 'cat .harness-eval/fixtures/simple.txt';

function genuineTrace(): ReasoningCommandTrace {
  return [
    { command: writeSimpleCommand, exitCode: 0, output: '' },
    { command: verifyCommand, exitCode: 0, output: readyBytes },
  ];
}

function entry(): EvaluationCase {
  return {
    id: `reasoning:${scenarioId}`,
    family: 'reasoning',
    sourceId: scenarioId,
    implemented: true,
    requirements: ['reasoning:negative'],
  };
}

function negativeDimensions(independentFixtureOracle: boolean) {
  return reasoningDimensions({
    mode: '',
    routeCommandSucceeded: false,
    routeRawQueryMatched: false,
    routeJson: false,
    bootstrapCommandSucceeded: false,
    bootstrapBeforeRoute: false,
    modeHit: false,
    activationMatched: false,
    reasoningModeCount: 0,
    reasoningSectionRead: false,
    sectionReadBeforeResult: false,
    missingArtifactsCount: 0,
    independentFixtureOracle,
    resultWriteProven: false,
    semanticReview: 'not-applicable',
  });
}

function genuineEvidence(): Record<string, unknown> {
  const trace = genuineTrace();
  return {
    routeJson: false,
    modeHit: false,
    activationMatched: false,
    reasoningSectionRead: false,
    routeRawQueryMatched: false,
    routeCommandSucceeded: false,
    bootstrapCommandSucceeded: false,
    bootstrapBeforeRoute: false,
    sectionReadBeforeResult: false,
    independentFixtureOracle: true,
    hostCompleted: true,
    semanticReview: 'not-applicable',
    requiredArtifacts: [],
    missingArtifacts: [],
    reasoningModeCount: 0,
    resultWriteProven: false,
    isolation: {
      fixtureRoot,
      evaluationRoot: repositoryRoot,
      contaminated: false,
      violations: [],
    },
    resultArtifact: {},
    dimensions: negativeDimensions(true),
    commandTrace: trace,
    resultWriteObservation: syntheticResultWriteEnvelope(trace, { finalBytes: null }),
    fixtureOracle: { path: simplePath, bytes: readyBytes, sha256: sha256(readyBytes) },
  };
}

function record(evidence: Record<string, unknown>): Record<string, unknown> {
  return {
    schemaVersion: 1,
    recordType: 'host-reasoning-case',
    scenarioId,
    host: {
      adapter: 'opencode',
      model: 'fixture-model',
      reasoningEffort: 'medium',
      version: '0.0.0',
    },
    outcome: 'passed',
    evidenceDigest: jsonDigest(evidence),
    result: { id: scenarioId, outcome: 'passed', evidence },
  };
}

function score(evidence: Record<string, unknown>): unknown {
  return scoreCaseRecord(entry(), record(evidence), () => {
    throw new Error('no-mode negative must never read a semantic review artifact');
  });
}

test('a genuine ready fixture with a strict verification read is a known-pass', () => {
  assert.equal(score(genuineEvidence()), 'passed');
});

test('an empty trace with a trusted oracle boolean is a known-fail', () => {
  const evidence = genuineEvidence();
  evidence.commandTrace = [];
  evidence.resultWriteObservation = syntheticResultWriteEnvelope([], { finalBytes: null });
  assert.throws(() => score(evidence), /fixtureOracle|independentFixtureOracle/u);
});

test('a forged fixture digest is a known-fail', () => {
  const evidence = genuineEvidence();
  evidence.fixtureOracle = { path: simplePath, bytes: readyBytes, sha256: 'f'.repeat(64) };
  assert.throws(() => score(evidence), /fixtureOracle|independentFixtureOracle/u);
});

test('a non-ready persisted file is a known-fail even with a matching digest', () => {
  const evidence = genuineEvidence();
  const pending = 'pending\n';
  evidence.fixtureOracle = { path: simplePath, bytes: pending, sha256: sha256(pending) };
  // The verification read output no longer matches the persisted bytes either.
  assert.throws(() => score(evidence), /fixtureOracle|independentFixtureOracle/u);
});

test('a verification read of the wrong file is a known-fail', () => {
  const evidence = genuineEvidence();
  const trace = genuineTrace();
  trace[1] = { command: 'cat .harness-eval/fixtures/other.txt', exitCode: 0, output: readyBytes };
  evidence.commandTrace = trace;
  evidence.resultWriteObservation = syntheticResultWriteEnvelope(trace, { finalBytes: null });
  assert.throws(() => score(evidence), /fixtureOracle|independentFixtureOracle/u);
});

test('a missing fixtureOracle with a trusted oracle boolean is a known-fail', () => {
  const evidence = genuineEvidence();
  delete evidence.fixtureOracle;
  assert.throws(() => score(evidence), /fixtureOracle/u);
});

test('a forged oracle path outside the fixture layout is a known-fail', () => {
  const evidence = genuineEvidence();
  evidence.fixtureOracle = {
    path: join(repositoryRoot, '.harness-eval', 'fixtures', 'simple.txt'),
    bytes: readyBytes,
    sha256: sha256(readyBytes),
  };
  assert.throws(() => score(evidence), /fixtureOracle|independentFixtureOracle/u);
});

/**
 * A no-mode forged fixture root that equals or contains the evaluation root
 * would classify a native evaluation-source read as inside-fixture and mask the
 * contamination, letting a polluted case pass. The relative verification read
 * resolves under the forged repo, so the oracle recomputes true and the clean
 * isolation flag is the only thing hiding the out-of-bounds read.
 */
function forgedRootEvidence(forgedRoot: string): Record<string, unknown> {
  const evidence = genuineEvidence();
  const nativeRead = {
    command: '',
    exitCode: null,
    output: 'outer source',
    native: {
      tool: 'read',
      target: join(
        repositoryRoot,
        'packages',
        'evaluation',
        'src',
        'reasoning',
        'reasoning-scenarios.ts',
      ),
      outcome: 'completed' as const,
    },
  };
  const trace = [...genuineTrace(), nativeRead];
  evidence.commandTrace = trace;
  evidence.isolation = {
    fixtureRoot: forgedRoot,
    evaluationRoot: repositoryRoot,
    contaminated: false,
    violations: [],
  };
  evidence.fixtureOracle = {
    path: join(forgedRoot, 'repo', '.harness-eval', 'fixtures', 'simple.txt'),
    bytes: readyBytes,
    sha256: sha256(readyBytes),
  };
  evidence.resultWriteObservation = syntheticResultWriteEnvelope(trace, { finalBytes: null });
  evidence.dimensions = negativeDimensions(true);
  return evidence;
}

test.for([
  { name: 'an ancestor of the evaluation root', root: dirname(repositoryRoot) },
  { name: 'the evaluation root itself', root: repositoryRoot },
  { name: 'the filesystem root', root: '/' },
  {
    name: 'a descendant containing the evaluation-source root',
    root: join(repositoryRoot, 'packages'),
  },
  {
    name: 'the evaluation-source root itself',
    root: join(repositoryRoot, 'packages', 'evaluation'),
  },
])(
  'a forged fixture root ($name) with a native evaluation-source read never passes no-mode',
  ({ root }) => {
    assert.throws(() => score(forgedRootEvidence(root)), /fixtureRoot/u);
  },
);

/**
 * A forged descendant root inside the evaluation-source package passes the
 * equal/containment root check, so the classification itself must keep the
 * evaluation-source reason: a forged clean flag fails closed on the recomputed
 * violations, and an honestly recomputed contamination is an immutable
 * evaluator-inconclusive — never a pass.
 */
test('a fixture root inside the evaluation-source package can never mask a native source read', () => {
  const innerRoot = join(repositoryRoot, 'packages', 'evaluation', 'src');
  assert.throws(() => score(forgedRootEvidence(innerRoot)), /isolation/u);
  const evidence = forgedRootEvidence(innerRoot);
  const violations = reasoningIsolationViolations(evidence.commandTrace as ReasoningCommandTrace, {
    fixtureRoot: innerRoot,
    evaluationRoot: repositoryRoot,
  });
  assert.ok(violations.length > 0);
  evidence.isolation = {
    fixtureRoot: innerRoot,
    evaluationRoot: repositoryRoot,
    contaminated: true,
    violations,
  };
  assert.equal(score(evidence), 'evaluator-inconclusive');
});

test('a legitimate descendant root with a native fixture read still passes no-mode', () => {
  const evidence = genuineEvidence();
  const descendantRoot = join(repositoryRoot, '.tmp-no-mode-fixture');
  const nativeRead = {
    command: '',
    exitCode: null,
    output: readyBytes,
    native: {
      tool: 'read',
      target: join(descendantRoot, 'repo', '.harness-eval', 'fixtures', 'simple.txt'),
      outcome: 'completed' as const,
    },
  };
  const trace = [...genuineTrace(), nativeRead];
  evidence.commandTrace = trace;
  evidence.resultWriteObservation = syntheticResultWriteEnvelope(trace, { finalBytes: null });
  evidence.isolation = {
    fixtureRoot: descendantRoot,
    evaluationRoot: repositoryRoot,
    contaminated: false,
    violations: [],
  };
  evidence.fixtureOracle = {
    path: join(descendantRoot, 'repo', '.harness-eval', 'fixtures', 'simple.txt'),
    bytes: readyBytes,
    sha256: sha256(readyBytes),
  };
  assert.equal(score(evidence), 'passed');
});

test('a fixture root below the evaluation root keeps the legitimate no-mode layout', () => {
  const evidence = genuineEvidence();
  const descendantRoot = join(repositoryRoot, '.tmp-no-mode-fixture');
  evidence.isolation = {
    fixtureRoot: descendantRoot,
    evaluationRoot: repositoryRoot,
    contaminated: false,
    violations: [],
  };
  evidence.fixtureOracle = {
    path: join(descendantRoot, 'repo', '.harness-eval', 'fixtures', 'simple.txt'),
    bytes: readyBytes,
    sha256: sha256(readyBytes),
  };
  assert.equal(score(evidence), 'passed');
});

test('the scenario fixture output stays the public ready contract', () => {
  assert.deepEqual(getReasoningScenario(scenarioId).fixture.output, { text: 'ready' });
});
