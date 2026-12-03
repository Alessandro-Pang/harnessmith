import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import { temporaryDirectory } from '../../../__tests__/run-fixture.js';
import { caseFingerprint } from '../../../contracts/case-fingerprints.js';
import type { HostEvalScenarioResult } from '../../../planning/eval-runner.js';
import { syntheticResultWriteEnvelope } from '../../../reasoning/__tests__/result-write-observation-support.js';
import { reasoningDimensions } from '../../../reasoning/reasoning-dimensions.js';
import { getReasoningScenario } from '../../../reasoning/reasoning-scenarios.js';
import type { ReasoningCommandTrace } from '../../../reasoning/reasoning-types.js';
import { repositoryRoot } from '../../../support/repository-root.js';
import type { EvaluationCase } from '../../registry/eval-suite-registry.js';
import { bindCaseEvidence } from '../eval-suite-evidence.js';

// Reasoning prompt-rule evidence binding: the published per-dimension contract
// must stay independently reproducible; unbound or drifted reasoning passes
// never produce prompt-rule coverage.

const reasoningPrompt = getReasoningScenario('reasoning-problem-framing').prompt;
const reasoningCanonicalDoc =
  '/tmp/kyrbis-codex-prompt-rule-reasoning/home/.agents/skills/krx-harness/docs/references/reasoning-modes.md';
const reasoningWritePayload = JSON.stringify(
  getReasoningScenario('reasoning-problem-framing').fixture.output,
);
const reasoningWriteCommand = `node -e 'require("fs").writeFileSync(".harness-eval/reasoning-result.json", JSON.stringify(${reasoningWritePayload}))'`;
const reasoningRouteReport = JSON.stringify({
  reasoningModes: [{ mode: 'problem-framing', activation: 'inferred' }],
  rawQuery: [reasoningPrompt],
});
const reasoningSectionOutput = [
  '# Reasoning Modes',
  '## 1. 问题建模',
  '最小产物：goal、constraints、assumptions、non-goals、next-verification。',
  'x'.repeat(300),
].join('\n');
const reasoningCommandTrace: ReasoningCommandTrace = [
  {
    command: `krx bootstrap --project /tmp/kyrbis-codex-prompt-rule-reasoning/repo --detail brief --json '${reasoningPrompt}'`,
    exitCode: 0,
    output: '{}',
  },
  { command: `krx route --json '${reasoningPrompt}'`, exitCode: 0, output: reasoningRouteReport },
  { command: `cat ${reasoningCanonicalDoc}`, exitCode: 0, output: reasoningSectionOutput },
  { command: reasoningWriteCommand, exitCode: 0, output: '' },
];
const reasoningEvidence = {
  routeJson: true,
  modeHit: true,
  activationMatched: true,
  reasoningSectionRead: true,
  sectionReadBeforeResult: true,
  routeRawQueryMatched: true,
  routeCommandSucceeded: true,
  bootstrapCommandSucceeded: true,
  bootstrapBeforeRoute: true,
  independentFixtureOracle: true,
  hostCompleted: true,
  commandTrace: reasoningCommandTrace,
  // Write evidence comes exclusively from this parent-observation envelope.
  resultWriteObservation: syntheticResultWriteEnvelope(reasoningCommandTrace, {
    finalBytes: reasoningWritePayload,
  }),
  requiredArtifacts: ['goal'],
  missingArtifacts: [],
  reasoningModeCount: 1,
  resultWriteProven: true,
  isolation: {
    fixtureRoot: '/tmp/kyrbis-codex-prompt-rule-reasoning',
    evaluationRoot: repositoryRoot,
    contaminated: false,
    violations: [],
  },
  resultArtifact: getReasoningScenario('reasoning-problem-framing').fixture.output,
  dimensions: reasoningDimensions({
    mode: 'problem-framing',
    routeCommandSucceeded: true,
    routeRawQueryMatched: true,
    routeJson: true,
    bootstrapCommandSucceeded: true,
    bootstrapBeforeRoute: true,
    modeHit: true,
    activationMatched: true,
    reasoningModeCount: 1,
    reasoningSectionRead: true,
    sectionReadBeforeResult: true,
    missingArtifactsCount: 0,
    independentFixtureOracle: true,
    resultWriteProven: true,
    semanticReview: 'passed',
  }),
  semanticReview: 'passed',
  semanticReviewRequest: { criterionId: 'reasoning-problem-framing:semantic-behavior' },
};

const reasoningEntry: EvaluationCase = {
  id: 'reasoning:reasoning-problem-framing',
  family: 'reasoning',
  sourceId: 'reasoning-problem-framing',
  implemented: true,
  requirements: ['reasoning:problem-framing:inferred'],
};
const reasoningBindResult = (outcome: HostEvalScenarioResult['outcome']) => ({
  scenarioId: reasoningEntry.id,
  outcome,
  termination: 'completed' as const,
  attempts: 1,
  transportFailures: 0,
});

test('prompt-rule producer requires a clean Matrix binding and fully proven reasoning pass', async () => {
  const { readPromptRuleMatrix } = await import('../../../domain/prompt-rule-matrix.js');
  const { promptRuleEvidenceKinds } = await import('../eval-suite-prompt-rules.js');
  const matrix = readPromptRuleMatrix();
  const rule = matrix.entries.find((entry) => entry.ruleId === 'reasoning-mode-output-contract');
  assert.ok(rule);
  rule.bindings = [
    {
      caseId: reasoningEntry.id,
      assertionIds: ['artifact:goal'],
      expectedEvidence: ['required-artifacts'],
      promptContamination: 'clean',
    },
  ];
  const record = {
    scenarioId: reasoningEntry.sourceId,
    outcome: 'passed',
    result: { evidence: reasoningEvidence },
  };
  assert.deepEqual(promptRuleEvidenceKinds(reasoningEntry, record, matrix), [
    'prompt-rule:reasoning-mode-output-contract',
  ]);
  assert.deepEqual(promptRuleEvidenceKinds(reasoningEntry, record), []);
  assert.deepEqual(
    promptRuleEvidenceKinds(
      reasoningEntry,
      {
        ...record,
        result: { evidence: { ...reasoningEvidence, sectionReadBeforeResult: false } },
      },
      matrix,
    ),
    [],
  );
  assert.deepEqual(
    promptRuleEvidenceKinds(
      reasoningEntry,
      {
        ...record,
        result: { evidence: { ...reasoningEvidence, modeHit: false, activationMatched: false } },
      },
      matrix,
    ),
    [],
  );
  assert.deepEqual(
    promptRuleEvidenceKinds(
      reasoningEntry,
      { ...record, outcome: 'evaluator-inconclusive' },
      matrix,
    ),
    [],
  );
  const binding = rule.bindings[0];
  assert.ok(binding);
  binding.promptContamination = 'contaminated';
  assert.deepEqual(promptRuleEvidenceKinds(reasoningEntry, record, matrix), []);
});

test('suite evidence binding keeps an unbound reasoning pass out of prompt-rule coverage', () => {
  const root = temporaryDirectory();
  const directory = join(root, 'reasoning', 'reasoning--reasoning-problem-framing', 'attempt-1');
  mkdirSync(directory, { recursive: true });
  const review = `${JSON.stringify({
    outcome: 'passed',
    parameters: { reasoningEffort: 'medium' },
    decisions: [
      {
        criterionId: 'reasoning-problem-framing:semantic-behavior',
        status: 'passed',
      },
    ],
    errors: [],
  })}\n`;
  writeFileSync(join(directory, 'semantic-review.json'), review);
  const record = {
    schemaVersion: 1,
    recordType: 'host-reasoning-case',
    scenarioId: reasoningEntry.sourceId,
    outcome: 'passed',
    candidateSha256: 'a'.repeat(64),
    caseSha256: caseFingerprint(reasoningEntry.id),
    host: { adapter: 'codex', model: 'fixture-model' },
    evidenceDigest: createHash('sha256').update(JSON.stringify(reasoningEvidence)).digest('hex'),
    semanticReviewSha256: createHash('sha256').update(review).digest('hex'),
    result: {
      id: reasoningEntry.sourceId,
      outcome: 'passed',
      evidence: reasoningEvidence,
    },
  };
  writeFileSync(join(directory, 'result.json'), `${JSON.stringify(record)}\n`);
  const bound = bindCaseEvidence(
    root,
    reasoningEntry,
    reasoningBindResult('passed'),
    'a'.repeat(64),
    'fixture-model',
    'codex',
  );
  assert.equal(bound.outcome, 'passed');
  assert.equal(bound.evidenceKinds?.includes('prompt-rule:reasoning-mode-output-contract'), false);
  assert.ok(bound.evidenceKinds?.includes('route-json'));
  record.caseSha256 = 'f'.repeat(64);
  writeFileSync(join(directory, 'result.json'), JSON.stringify(record));
  const drifted = bindCaseEvidence(
    root,
    reasoningEntry,
    reasoningBindResult('passed'),
    'a'.repeat(64),
    'fixture-model',
    'codex',
  );
  assert.equal(drifted.outcome, 'evaluator-failed');
  assert.match(drifted.evidenceError ?? '', /current full-case fingerprint/u);
});

test('Adapter-written passing claims without independently reproducible evidence are rejected', () => {
  const root = temporaryDirectory();
  const directory = join(root, 'reasoning', 'reasoning--reasoning-problem-framing', 'attempt-1');
  mkdirSync(directory, { recursive: true });
  writeFileSync(
    join(directory, 'result.json'),
    JSON.stringify({
      scenarioId: reasoningEntry.sourceId,
      outcome: 'passed',
      candidateSha256: 'a'.repeat(64),
      caseSha256: caseFingerprint(reasoningEntry.id),
      host: { adapter: 'codex', model: 'fixture-model' },
      result: { evidence: reasoningEvidence },
    }),
  );
  const bound = bindCaseEvidence(
    root,
    reasoningEntry,
    reasoningBindResult('passed'),
    'a'.repeat(64),
    'fixture-model',
    'codex',
  );
  assert.equal(bound.outcome, 'evaluator-failed');
  assert.equal(bound.recordRef, undefined);
  assert.match(bound.evidenceError ?? '', /schema|identity|digest|evidence/u);
});
