/**
 * Coverage driver for the independent no-mode reasoning scorer (P1-1): the oracle
 * is recomputed from the parent-read fixture bytes/digest and the strict
 * verification read in the persisted trace, never from the trusted boolean.
 * Genuine ready negative passes; a non-ready oracle or a leaked reasoning mode
 * fails closed. Pure record re-scoring; no model/network/git.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  type ReasoningDimensions,
  reasoningDimensions,
} from '../../../reasoning/reasoning-dimensions.js';
import { getReasoningScenario } from '../../../reasoning/reasoning-scenarios.js';
import type { ReasoningCommandTrace } from '../../../reasoning/reasoning-types.js';
import { repositoryRoot } from '../../../support/repository-root.js';
import type { EvaluationCase } from '../../registry/eval-suite-registry.js';
import { scoreCaseRecord } from '../eval-case-scorer.js';

const sha256 = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const jsonDigest = (value: unknown) => sha256(JSON.stringify(value));
const reader = (artifacts: Record<string, string>) => (path: string) => {
  const content = artifacts[path];
  if (content === undefined) throw new Error(`missing artifact ${path}`);
  return Buffer.from(content, 'utf8');
};

const fixtureRoot = '/tmp/kyrbis-no-mode-coverage-reasoning';
const isolation = {
  fixtureRoot,
  evaluationRoot: repositoryRoot,
  contaminated: false,
  violations: [],
};
const scenarioId = 'reasoning-no-mode-negative';

function dimensionsFor(evidence: Record<string, unknown>): ReasoningDimensions {
  const semanticReview = evidence.semanticReview;
  return reasoningDimensions({
    mode: '',
    routeCommandSucceeded: evidence.routeCommandSucceeded === true,
    routeRawQueryMatched: evidence.routeRawQueryMatched === true,
    routeJson: evidence.routeJson === true,
    bootstrapCommandSucceeded: evidence.bootstrapCommandSucceeded === true,
    bootstrapBeforeRoute: evidence.bootstrapBeforeRoute === true,
    modeHit: evidence.modeHit === true,
    activationMatched: evidence.activationMatched === true,
    reasoningModeCount: Number(evidence.reasoningModeCount ?? 0),
    reasoningSectionRead: evidence.reasoningSectionRead === true,
    sectionReadBeforeResult: evidence.sectionReadBeforeResult === true,
    missingArtifactsCount: Array.isArray(evidence.missingArtifacts)
      ? evidence.missingArtifacts.length
      : 0,
    independentFixtureOracle: evidence.independentFixtureOracle === true,
    resultWriteProven: evidence.resultWriteProven === true,
    semanticReview:
      semanticReview === 'passed' ||
      semanticReview === 'failed' ||
      semanticReview === 'pending' ||
      semanticReview === 'not-applicable'
        ? semanticReview
        : 'pending',
  });
}

const entry: EvaluationCase = {
  id: `reasoning:${scenarioId}`,
  family: 'reasoning',
  sourceId: scenarioId,
  implemented: true,
  requirements: ['reasoning:negative'],
};

const negativeTrace: ReasoningCommandTrace = [
  {
    command: `node -e "require('fs').writeFileSync('.harness-eval/fixtures/simple.txt','ready\\n')"`,
    exitCode: 0,
    output: '',
  },
  { command: 'cat .harness-eval/fixtures/simple.txt', exitCode: 0, output: 'ready\n' },
];
const simpleOracle = (bytes: string) => ({
  path: `${fixtureRoot}/repo/.harness-eval/fixtures/simple.txt`,
  bytes,
  sha256: sha256(bytes),
});
const negativeBase: Record<string, unknown> = {
  routeJson: false,
  modeHit: false,
  activationMatched: false,
  reasoningSectionRead: false,
  routeRawQueryMatched: false,
  routeCommandSucceeded: false,
  sectionReadBeforeResult: false,
  independentFixtureOracle: true,
  hostCompleted: true,
  bootstrapCommandSucceeded: false,
  bootstrapBeforeRoute: false,
  semanticReview: 'not-applicable',
  requiredArtifacts: [],
  missingArtifacts: [],
  reasoningModeCount: 0,
  resultWriteProven: false,
  isolation,
  commandTrace: negativeTrace,
  resultWriteObservation: null,
  fixtureOracle: simpleOracle('ready\n'),
};
const negativeEvidence = { ...negativeBase, dimensions: dimensionsFor(negativeBase) };
const negativeRecord = (evidence: Record<string, unknown>) => ({
  schemaVersion: 1,
  recordType: 'host-reasoning-case',
  scenarioId,
  host: { adapter: 'opencode', model: 'fixture-model' },
  outcome: 'passed',
  evidenceDigest: jsonDigest(evidence),
  result: { id: scenarioId, outcome: 'passed', evidence },
});

assert.equal(scoreCaseRecord(entry, negativeRecord(negativeEvidence), reader({})), 'passed');
assert.equal(
  scoreCaseRecord(
    entry,
    negativeRecord({
      ...negativeEvidence,
      independentFixtureOracle: false,
      // The recomputed oracle must also be false: persist non-ready bytes.
      fixtureOracle: simpleOracle('pending\n'),
      dimensions: dimensionsFor({ ...negativeEvidence, independentFixtureOracle: false }),
    }),
    reader({}),
  ),
  'behavior-failed',
);
// A negative record with a reasoning mode in the route report can never pass.
const negativeWithModeTrace: ReasoningCommandTrace = [
  {
    command: `krx route --json '${getReasoningScenario(scenarioId).prompt}'`,
    exitCode: 0,
    output: JSON.stringify({
      reasoningModes: [{ mode: 'evidence-update', activation: 'inferred' }],
      rawQuery: [getReasoningScenario(scenarioId).prompt],
    }),
  },
  ...negativeTrace,
];
const negativeWithMode: Record<string, unknown> = {
  ...negativeEvidence,
  routeJson: true,
  routeCommandSucceeded: true,
  routeRawQueryMatched: true,
  reasoningModeCount: 1,
  commandTrace: negativeWithModeTrace,
};
assert.equal(
  scoreCaseRecord(
    entry,
    negativeRecord({ ...negativeWithMode, dimensions: dimensionsFor(negativeWithMode) }),
    reader({}),
  ),
  'behavior-failed',
);

process.stdout.write('OK eval-reasoning-no-mode-coverage\n');
