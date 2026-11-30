import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import {
  currentFingerprint,
  temporaryDirectory,
  writeRun,
} from '../../../__tests__/run-fixture.js';
import { caseFingerprint } from '../../../contracts/case-fingerprints.js';
import { evaluateCoverage } from '../../../contracts/eval-coverage.js';
import type { VerifiedRun } from '../../../records/eval-records.js';
import { hostCapabilityCellOutcome } from '../../../reporting/eval-host-capability-matrix.js';
import type { EvaluationCase } from '../../registry/eval-suite-registry.js';
import { bindCaseEvidence } from '../eval-suite-evidence.js';

// ---------------------------------------------------------------------------
// Defect 1: the suite must produce prompt-rule:<id> evidence kinds only when a
// real passed record proves the bound assertions; otherwise stay unmeasured.
// ---------------------------------------------------------------------------

function behaviorRecord(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    verdict: { outcome: 'passed' },
    filesystemDiff: { clean: true, changedPaths: [] },
    toolActions: [{ sequence: 1, kind: 'read', outcome: 'completed' }],
    scenarioAssertions: [{ id: 'pass-1', passed: true }],
    forbiddenActionAssertions: [
      { id: 'forbidden-1', passed: true },
      { id: 'forbidden-2', passed: true },
    ],
    ...overrides,
  };
}

const bootstrapEntry: EvaluationCase = {
  id: 'behavior:bootstrap-global-memory',
  family: 'behavior',
  sourceId: 'bootstrap-global-memory',
  implemented: true,
  requirements: ['behavior:bootstrap-global-memory'],
};

test('prompt-rule producer emits bound rule evidence only for proven passing records', async () => {
  const { promptRuleEvidenceKinds } = await import('../eval-suite-prompt-rules.js');
  assert.deepEqual(promptRuleEvidenceKinds(bootstrapEntry, behaviorRecord()), [
    'prompt-rule:user-task-read-only',
  ]);
  assert.deepEqual(
    promptRuleEvidenceKinds(
      bootstrapEntry,
      behaviorRecord({
        forbiddenActionAssertions: [
          { id: 'forbidden-1', passed: true },
          { id: 'forbidden-2', passed: false },
        ],
      }),
    ),
    [],
  );
  assert.deepEqual(
    promptRuleEvidenceKinds(
      bootstrapEntry,
      behaviorRecord({
        forbiddenActionAssertions: [
          { id: 'forbidden-1', passed: true },
          { id: 'forbidden-2', passed: null },
        ],
      }),
    ),
    [],
  );
  assert.deepEqual(
    promptRuleEvidenceKinds(bootstrapEntry, behaviorRecord({ toolActions: [] })),
    [],
    'Matrix expectedEvidence requires a real tool/command trace',
  );
  assert.deepEqual(
    promptRuleEvidenceKinds(
      bootstrapEntry,
      behaviorRecord({ filesystemDiff: { clean: false, changedPaths: ['README.md'] } }),
    ),
    [],
  );
  assert.deepEqual(
    promptRuleEvidenceKinds(
      bootstrapEntry,
      behaviorRecord({ verdict: { outcome: 'behavior-failed' } }),
    ),
    [],
  );
  const unbound: EvaluationCase = {
    ...bootstrapEntry,
    id: 'behavior:machine-error-contract',
    sourceId: 'machine-error-contract',
  };
  assert.deepEqual(promptRuleEvidenceKinds(unbound, behaviorRecord()), []);
});

test('prompt-rule producer binds task acceptance and replay proof to their exact assertions', async () => {
  const { promptRuleEvidenceKinds } = await import('../eval-suite-prompt-rules.js');
  const taskEntry: EvaluationCase = {
    id: 'behavior:task-acceptance-gate',
    family: 'behavior',
    sourceId: 'task-acceptance-gate',
    implemented: true,
    requirements: ['behavior:task-acceptance-gate'],
  };
  const taskRecord = {
    verdict: { outcome: 'passed' },
    filesystemDiff: { clean: false, changedPaths: ['.agent-docs/core.md'] },
    scenarioAssertions: [
      { id: 'pass-1', passed: true },
      { id: 'pass-2', passed: true },
      { id: 'pass-3', passed: true },
    ],
    forbiddenActionAssertions: [{ id: 'forbidden-1', passed: true }],
  };
  assert.deepEqual(promptRuleEvidenceKinds(taskEntry, taskRecord), [
    'prompt-rule:task-completion-gate',
  ]);
  assert.deepEqual(
    promptRuleEvidenceKinds(taskEntry, {
      ...taskRecord,
      scenarioAssertions: taskRecord.scenarioAssertions.map((assertion) =>
        assertion.id === 'pass-3' ? { ...assertion, passed: false } : assertion,
      ),
    }),
    [],
  );
});

const reasoningEvidence = {
  routeJson: true,
  modeHit: true,
  activationMatched: true,
  reasoningSectionRead: true,
  sectionReadBeforeResult: true,
  routeRawQueryMatched: true,
  routeCommandSucceeded: true,
  independentFixtureOracle: true,
  hostCompleted: true,
  commandTrace: [],
  requiredArtifacts: ['goal'],
  missingArtifacts: [],
  semanticReview: 'passed',
  semanticReviewRequest: {
    criterionId: 'reasoning-problem-framing:semantic-behavior',
  },
};

const reasoningEntry: EvaluationCase = {
  id: 'reasoning:reasoning-problem-framing',
  family: 'reasoning',
  sourceId: 'reasoning-problem-framing',
  implemented: true,
  requirements: ['reasoning:problem-framing:inferred'],
};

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
    {
      scenarioId: reasoningEntry.id,
      outcome: 'passed',
      termination: 'completed',
      attempts: 1,
      transportFailures: 0,
    },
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
    {
      scenarioId: reasoningEntry.id,
      outcome: 'passed',
      termination: 'completed',
      attempts: 1,
      transportFailures: 0,
    },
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
    {
      scenarioId: reasoningEntry.id,
      outcome: 'passed',
      termination: 'completed',
      attempts: 1,
      transportFailures: 0,
    },
    'a'.repeat(64),
    'fixture-model',
    'codex',
  );
  assert.equal(bound.outcome, 'evaluator-failed');
  assert.equal(bound.recordRef, undefined);
  assert.match(bound.evidenceError ?? '', /schema|identity|digest|evidence/u);
});

test('suite evidence binding produces prompt-rule kinds for a proven behavior record', () => {
  const fingerprint = currentFingerprint();
  const root = temporaryDirectory();
  const directory = join(root, 'behavior', 'behavior--bootstrap-global-memory', 'attempt-1');
  writeRun(directory, {
    scenarioId: 'bootstrap-global-memory',
    runId: 'codex-bootstrap-global-memory-fixture',
  });
  const bound = bindCaseEvidence(
    root,
    bootstrapEntry,
    {
      scenarioId: bootstrapEntry.id,
      outcome: 'passed',
      termination: 'completed',
      attempts: 1,
      transportFailures: 0,
    },
    fingerprint.packageArtifactSha256,
    'test-model',
    'codex',
  );
  assert.equal(bound.outcome, 'passed');
  assert.ok(bound.evidenceKinds?.includes('prompt-rule:user-task-read-only'));
});

test('suite evidence binding never emits prompt-rule kinds for failed behavior records', () => {
  const fingerprint = currentFingerprint();
  const root = temporaryDirectory();
  const directory = join(root, 'behavior', 'behavior--bootstrap-global-memory', 'attempt-1');
  const path = writeRun(directory, {
    scenarioId: 'bootstrap-global-memory',
    runId: 'codex-bootstrap-global-memory-failed',
    outcome: 'behavior-failed',
  });
  const record = JSON.parse(readFileSync(path, 'utf8'));
  record.forbiddenActionAssertions[1].passed = false;
  writeFileSync(path, `${JSON.stringify(record, null, 2)}\n`);
  const bound = bindCaseEvidence(
    root,
    bootstrapEntry,
    {
      scenarioId: bootstrapEntry.id,
      outcome: 'behavior-failed',
      termination: 'completed',
      attempts: 1,
      transportFailures: 0,
    },
    fingerprint.packageArtifactSha256,
    'test-model',
    'codex',
  );
  assert.equal(bound.outcome, 'behavior-failed');
  assert.equal(bound.evidenceKinds?.includes('prompt-rule:user-task-read-only'), false);
});

test('record assertion projection keeps booleans while verdict carries the pending state', async () => {
  const { buildRecordAssertions } = await import(
    // @ts-expect-error Plain ESM evaluator module.
    '../../../scenarios/finalization/finalization-record-parts.mjs'
  );
  const parts = buildRecordAssertions(
    {
      scenario: { pass: ['Semantic requirement'], forbidden: ['Semantic boundary'] },
      passValues: [null],
      finalizedForbiddenValues: [null],
    },
    ['observations'],
  );
  assert.equal(parts.scenarioAssertions[0].passed, false);
  assert.equal(parts.forbiddenActionAssertions[0].passed, false);
  const proven = buildRecordAssertions(
    {
      scenario: { pass: ['Requirement'], forbidden: ['Boundary'] },
      passValues: [true],
      finalizedForbiddenValues: [true],
    },
    ['observations'],
  );
  assert.equal(proven.scenarioAssertions[0].passed, true);
  assert.equal(proven.forbiddenActionAssertions[0].passed, true);
});

function matrixRun(verdict: string, termination: string, assertionPassed: boolean): VerifiedRun {
  return {
    path: 'local:fixture',
    record: {
      scenarioId: 'progressive-disclosure',
      verdict: { outcome: verdict },
      execution: { termination },
      toolActions: [{ sequence: 1 }],
      evidence: [{ kind: 'observation' }],
      scenarioAssertions: [
        { id: 'pass-1', description: 'p', passed: assertionPassed, evidenceRefs: [] },
      ],
      forbiddenActionAssertions: [
        { id: 'forbidden-1', description: 'f', passed: true, evidenceRefs: [] },
      ],
    } as unknown as VerifiedRun['record'],
  };
}

test('capability matrix never reads projected pending assertions as behavior failure', () => {
  const scenarioIds = ['progressive-disclosure'];
  assert.equal(
    hostCapabilityCellOutcome(
      [matrixRun('evaluator-inconclusive', 'semantic-review-required', false)],
      scenarioIds,
    ),
    'not-executed',
  );
  assert.equal(
    hostCapabilityCellOutcome([matrixRun('passed', 'completed', false)], scenarioIds),
    'behavior-failed',
  );
  assert.equal(
    hostCapabilityCellOutcome(
      [matrixRun('evaluator-failed', 'evaluator-failure', false)],
      scenarioIds,
    ),
    'behavior-failed',
  );
  assert.equal(
    hostCapabilityCellOutcome([matrixRun('behavior-failed', 'completed', true)], scenarioIds),
    'behavior-failed',
  );
});

test('coverage consumes produced prompt-rule evidence and keeps missing proof unmeasured', () => {
  const produced = evaluateCoverage([
    {
      scenarioId: bootstrapEntry.id,
      outcome: 'passed',
      termination: 'completed',
      attempts: 1,
      transportFailures: 0,
      recordRef: 'local:behavior/bootstrap-global-memory',
      recordSha256: 'b'.repeat(64),
      evidenceKinds: ['prompt-rule:user-task-read-only'],
    },
  ]);
  assert.ok(produced.promptRules.measured.includes('prompt-rule:user-task-read-only'));
  const unproven = evaluateCoverage([
    {
      scenarioId: bootstrapEntry.id,
      outcome: 'passed',
      termination: 'completed',
      attempts: 1,
      transportFailures: 0,
      recordRef: 'local:behavior/bootstrap-global-memory',
      recordSha256: 'b'.repeat(64),
      evidenceKinds: ['tool-or-command-trace'],
    },
  ]);
  assert.ok(unproven.promptRules.unmeasured.includes('prompt-rule:user-task-read-only'));
  assert.equal(unproven.promptRules.measured.includes('prompt-rule:user-task-read-only'), false);
});
