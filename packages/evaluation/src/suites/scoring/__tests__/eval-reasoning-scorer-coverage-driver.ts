/**
 * Coverage driver for the independent reasoning case scorer: genuine-trace
 * positives for both Hosts, every fail-closed shape/identity/semantic branch,
 * and the trace-recomputation rejection. Pure record re-scoring over local
 * artifacts; no model/network/git. Forged-record negative chains live in
 * eval-reasoning-forged-records.test.ts.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { syntheticResultWriteEnvelope } from '../../../reasoning/__tests__/result-write-observation-support.js';
import {
  type ReasoningDimensions,
  reasoningDimensions,
} from '../../../reasoning/reasoning-dimensions.js';
import {
  getReasoningScenario,
  reasoningSectionEvidence,
} from '../../../reasoning/reasoning-scenarios.js';
import type { ReasoningCommandTrace } from '../../../reasoning/reasoning-types.js';
import { semanticJudgeModelParameters } from '../../../scoring/model/judge-binding.js';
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

// --- reasoning scorer -------------------------------------------------------
type ReasoningHost = 'codex' | 'opencode';
const reasoningScenarioId: Record<ReasoningHost, string> = {
  codex: 'reasoning-problem-framing',
  opencode: 'reasoning-evidence-update',
};
const scorerFixtureRoot = '/tmp/kyrbis-scorer-coverage-reasoning';
const scorerCanonicalDoc = `${scorerFixtureRoot}/home/.agents/skills/krx-harness/docs/references/reasoning-modes.md`;

function reasoningSectionOutput(mode: string): string {
  const section = reasoningSectionEvidence[mode];
  if (!section) throw new Error(`unknown section mode ${mode}`);
  return [
    '# Reasoning Modes',
    `## ${section.heading}`,
    `${section.marker}：goal。`,
    'x'.repeat(300),
  ].join('\n');
}

/** The public schema-conformant artifact (the published minimal example). */
const genuineWritePayload: Record<ReasoningHost, string> = {
  codex: JSON.stringify(getReasoningScenario(reasoningScenarioId.codex).fixture.output),
  opencode: JSON.stringify(getReasoningScenario(reasoningScenarioId.opencode).fixture.output),
};

/** Both Hosts share the bootstrap→route→section→proven-write structural contract. */
function genuineReasoningTrace(host: ReasoningHost): ReasoningCommandTrace {
  const scenario = getReasoningScenario(reasoningScenarioId[host]);
  const report = JSON.stringify({
    reasoningModes: [{ mode: scenario.mode, activation: scenario.activation }],
    rawQuery: [scenario.prompt],
  });
  const writePayload = JSON.stringify(scenario.fixture.output);
  return [
    {
      command: `krx bootstrap --project ${scorerFixtureRoot}/repo --detail brief --json '${scenario.prompt}'`,
      exitCode: 0,
      output: '{}',
    },
    { command: `krx route --json '${scenario.prompt}'`, exitCode: 0, output: report },
    {
      command: `cat ${scorerCanonicalDoc}`,
      exitCode: 0,
      output: reasoningSectionOutput(scenario.mode),
    },
    {
      command: `node -e 'require("fs").writeFileSync(".harness-eval/reasoning-result.json", JSON.stringify(${writePayload}))'`,
      exitCode: 0,
      output: '',
    },
  ];
}

const scorerIsolation = {
  fixtureRoot: scorerFixtureRoot,
  evaluationRoot: repositoryRoot,
  contaminated: false,
  violations: [],
};

/** Dimensions derived from the persisted evidence fields (observer/scorer parity). */
function dimensionsFor(scenarioId: string, evidence: Record<string, unknown>): ReasoningDimensions {
  const scenario = getReasoningScenario(scenarioId);
  const semanticReview = evidence.semanticReview;
  return reasoningDimensions({
    mode: scenario.mode,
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

function genuineReasoningEvidence(host: ReasoningHost): Record<string, unknown> {
  const scenarioId = reasoningScenarioId[host];
  const scenario = getReasoningScenario(scenarioId);
  const base: Record<string, unknown> = {
    routeJson: true,
    modeHit: true,
    activationMatched: true,
    reasoningSectionRead: true,
    routeRawQueryMatched: true,
    routeCommandSucceeded: true,
    bootstrapCommandSucceeded: true,
    bootstrapBeforeRoute: true,
    sectionReadBeforeResult: true,
    independentFixtureOracle: true,
    hostCompleted: true,
    semanticReview: 'passed',
    semanticReviewRequest: { criterionId: `${scenarioId}:semantic-behavior` },
    requiredArtifacts: [],
    missingArtifacts: [],
    reasoningModeCount: 1,
    resultWriteProven: true,
    isolation: scorerIsolation,
    resultArtifact: scenario.fixture.output,
    commandTrace: genuineReasoningTrace(host),
    resultWriteObservation: syntheticResultWriteEnvelope(genuineReasoningTrace(host), {
      finalBytes: genuineWritePayload[host],
    }),
  };
  return { ...base, dimensions: dimensionsFor(scenarioId, base) };
}

const reasoningEntry = (scenarioId: string): EvaluationCase => {
  const scenario = getReasoningScenario(scenarioId);
  return {
    id: `reasoning:${scenarioId}`,
    family: 'reasoning',
    sourceId: scenarioId,
    implemented: true,
    requirements: scenario.mode
      ? [`reasoning:${scenario.mode}:${scenario.activation}`]
      : ['reasoning:negative'],
  };
};
const reasoningReview = (scenarioId: string) =>
  JSON.stringify({
    outcome: 'passed',
    parameters: semanticJudgeModelParameters,
    errors: [],
    decisions: [{ criterionId: `${scenarioId}:semantic-behavior`, status: 'passed' }],
  });
const reasoningRecord = (
  host: ReasoningHost,
  evidence: Record<string, unknown>,
  overrides: Record<string, unknown> = {},
) => {
  const scenarioId = reasoningScenarioId[host];
  const review = reasoningReview(scenarioId);
  return {
    schemaVersion: 1,
    recordType: 'host-reasoning-case',
    scenarioId,
    host: { adapter: host, model: 'fixture-model' },
    outcome: 'passed',
    evidenceDigest: jsonDigest(evidence),
    result: { id: scenarioId, outcome: 'passed', evidence },
    semanticReviewSha256: sha256(review),
    ...overrides,
  };
};
const scoreReasoningRecord = (
  host: ReasoningHost,
  evidence: Record<string, unknown>,
  overrides: Record<string, unknown> = {},
) =>
  scoreCaseRecord(
    reasoningEntry(reasoningScenarioId[host]),
    reasoningRecord(host, evidence, overrides),
    reader({ 'semantic-review.json': reasoningReview(reasoningScenarioId[host]) }),
  );

/** Mutate evidence and keep the persisted dimensions consistent with it. */
function withEvidence(
  host: ReasoningHost,
  overrides: Record<string, unknown>,
): Record<string, unknown> {
  const evidence = { ...genuineReasoningEvidence(host), ...overrides };
  return { ...evidence, dimensions: dimensionsFor(reasoningScenarioId[host], evidence) };
}

for (const host of ['codex', 'opencode'] as const) {
  assert.equal(scoreReasoningRecord(host, genuineReasoningEvidence(host)), 'passed', host);
}
const codexGood = genuineReasoningEvidence('codex');
const identityCases: Array<[Record<string, unknown>, RegExp]> = [
  [{ schemaVersion: 2 }, /identity or schema/u],
  [{ recordType: 'other' }, /identity or schema/u],
  [{ scenarioId: 'other' }, /identity or schema/u],
  [{ result: { id: 'other', outcome: 'passed', evidence: codexGood } }, /disagree/u],
  [{ evidenceDigest: '0'.repeat(64) }, /evidenceDigest/u],
  [{ semanticReviewSha256: '0'.repeat(64) }, /digest does not match/u],
];
for (const [overrides, pattern] of identityCases) {
  assert.throws(() => scoreReasoningRecord('codex', codexGood, overrides), pattern);
}
assert.throws(
  () => scoreReasoningRecord('codex', { ...codexGood, routeJson: 'yes' }),
  /must be boolean/u,
);
assert.throws(
  () => scoreReasoningRecord('codex', { ...codexGood, requiredArtifacts: 'nope' }),
  /must be an array/u,
);
assert.throws(
  () => scoreReasoningRecord('codex', { ...codexGood, commandTrace: [] }),
  /does not match the persisted commandTrace/u,
);
assert.throws(
  () =>
    scoreCaseRecord(
      reasoningEntry(reasoningScenarioId.codex),
      {
        ...reasoningRecord('codex', codexGood),
        host: { adapter: 'claude-code', model: 'fixture-model' },
      },
      reader({}),
    ),
  /host adapter is not supported/u,
);
const evaluatorFailedEvidence = {
  routeJson: false,
  modeHit: false,
  activationMatched: false,
  reasoningSectionRead: false,
  routeRawQueryMatched: false,
  routeCommandSucceeded: false,
  sectionReadBeforeResult: false,
  independentFixtureOracle: false,
  hostCompleted: false,
  semanticReview: 'pending',
  requiredArtifacts: [],
  missingArtifacts: [],
  commandTrace: [],
};
for (const host of ['codex', 'opencode'] as const) {
  const evidence = evaluatorFailedEvidence;
  assert.equal(
    scoreReasoningRecord(host, evidence, {
      outcome: 'evaluator-failed',
      result: {
        id: reasoningScenarioId[host],
        outcome: 'evaluator-failed',
        evidence,
        error: 'boom',
      },
    }),
    'evaluator-failed',
    host,
  );
  assert.equal(
    scoreReasoningRecord(host, { ...genuineReasoningEvidence(host), hostCompleted: false }),
    'infra-inconclusive',
    host,
  );
}
const noSectionTrace = genuineReasoningTrace('opencode').map((entry, index) =>
  index === 2 ? { ...entry, output: 'section output without the marker' } : entry,
);
assert.equal(
  scoreReasoningRecord(
    'opencode',
    withEvidence('opencode', {
      reasoningSectionRead: false,
      sectionReadBeforeResult: false,
      commandTrace: noSectionTrace,
    }),
  ),
  'behavior-failed',
);
// Bootstrap evidence is typed, recomputed, and enforced item by item for both
// Hosts; a missing or late bootstrap can never score passed.
for (const host of ['codex', 'opencode'] as const) {
  assert.throws(
    () =>
      scoreReasoningRecord(host, {
        ...genuineReasoningEvidence(host),
        bootstrapBeforeRoute: 'yes',
      }),
    /must be boolean/u,
  );
  const missingSuccess: Record<string, unknown> = { ...genuineReasoningEvidence(host) };
  delete missingSuccess.bootstrapCommandSucceeded;
  assert.throws(
    () => scoreReasoningRecord(host, missingSuccess),
    /bootstrapCommandSucceeded is missing/u,
  );
  const lateBootstrapTrace = (() => {
    const trace = genuineReasoningTrace(host);
    const at = (index: number) => {
      const entry = trace[index];
      if (!entry) throw new Error(`missing trace entry ${index}`);
      return entry;
    };
    return [at(1), at(2), at(3), at(0)];
  })();
  const lateBootstrapMissingOrder: Record<string, unknown> = {
    ...genuineReasoningEvidence(host),
    commandTrace: lateBootstrapTrace,
  };
  delete lateBootstrapMissingOrder.bootstrapBeforeRoute;
  assert.throws(
    () => scoreReasoningRecord(host, lateBootstrapMissingOrder),
    /bootstrapBeforeRoute is missing/u,
  );
  assert.throws(
    () =>
      scoreReasoningRecord(host, {
        ...genuineReasoningEvidence(host),
        commandTrace: lateBootstrapTrace,
        bootstrapBeforeRoute: true,
      }),
    /bootstrapBeforeRoute does not match/u,
  );
  assert.equal(
    scoreReasoningRecord(
      host,
      withEvidence(host, {
        commandTrace: lateBootstrapTrace,
        bootstrapBeforeRoute: false,
        semanticReview: 'pending',
      }),
    ),
    'behavior-failed',
  );
  // A route-only trace (no bootstrap) can never be rescued by a trusted boolean.
  assert.throws(
    () =>
      scoreReasoningRecord(host, {
        ...genuineReasoningEvidence(host),
        commandTrace: genuineReasoningTrace(host).slice(1),
      }),
    /bootstrapCommandSucceeded does not match/u,
  );
}
assert.equal(
  scoreReasoningRecord('codex', withEvidence('codex', { missingArtifacts: ['x'] })),
  'behavior-failed',
);
assert.equal(
  scoreReasoningRecord('codex', withEvidence('codex', { semanticReview: 'failed' })),
  'behavior-failed',
);
assert.equal(
  scoreReasoningRecord('codex', withEvidence('codex', { semanticReview: 'pending' })),
  'evaluator-inconclusive',
);
const badReview = JSON.stringify({
  outcome: 'failed',
  parameters: semanticJudgeModelParameters,
  errors: [],
  decisions: [{ criterionId: 'reasoning-problem-framing:semantic-behavior', status: 'passed' }],
});
assert.throws(
  () =>
    scoreCaseRecord(
      reasoningEntry(reasoningScenarioId.codex),
      reasoningRecord('codex', codexGood, { semanticReviewSha256: sha256(badReview) }),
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
      reasoningEntry(reasoningScenarioId.codex),
      reasoningRecord('codex', codexGood, { semanticReviewSha256: sha256(unboundReview) }),
      reader({ 'semantic-review.json': unboundReview }),
    ),
  /not bound/u,
);

process.stdout.write('OK eval-reasoning-scorer-coverage\n');
