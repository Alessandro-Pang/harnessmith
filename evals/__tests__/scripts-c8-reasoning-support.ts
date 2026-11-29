import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getReasoningScenario } from '../../scripts/evaluation/codex/reasoning/eval-codex-reasoning-scenarios.js';
import {
  boundTraceOutput,
  commandEvents,
  jsonObjects,
} from '../../scripts/evaluation/codex/reasoning/eval-codex-reasoning-trace.js';
import type {
  ReasoningResult,
  ReasoningScenario,
} from '../../scripts/evaluation/codex/reasoning/eval-codex-reasoning-types.js';
import { resolveReasoningSemanticVerdict } from '../../scripts/evaluation/codex/reasoning/eval-codex-reasoning-verdict.js';
import { promptRuleEvidenceKinds } from '../../scripts/evaluation/codex/suite/eval-suite-prompt-rules.js';
import type { EvaluationCase } from '../../scripts/evaluation/codex/suite/eval-suite-registry.js';
import { evaluationContractDigest } from '../../scripts/evaluation/codex/suite/eval-suite-registry.js';
import { readReasoningResultArtifact } from '../../scripts/evaluation/codex/support/reasoning-artifact.js';
import { reasoningEvaluatorFailure } from '../../scripts/evaluation/codex/support/reasoning-failure.js';

function pendingResult(overrides: Partial<ReasoningResult> = {}): ReasoningResult {
  return {
    id: 'reasoning-problem-framing',
    outcome: 'evaluator-inconclusive',
    evidence: {
      routeJson: true,
      modeHit: true,
      activationMatched: true,
      reasoningSectionRead: true,
      requiredArtifacts: ['goal'],
      missingArtifacts: [],
      hostCompleted: true,
      routeRawQueryMatched: true,
      routeCommandSucceeded: true,
      sectionReadBeforeResult: true,
      independentFixtureOracle: true,
      semanticReview: 'pending',
      commandTrace: [],
      semanticReviewRequest: {
        criterionId: 'pass-1',
        criterion: 'The artifact frames the problem',
        task: 'reasoning',
        evidenceRefs: ['result'],
      },
    },
    ...overrides,
  };
}

function coverReasoningVerdict(): void {
  const pending = pendingResult();
  const passed = resolveReasoningSemanticVerdict(pending, { outcome: 'passed' });
  assert.equal(passed.outcome, 'passed');
  assert.equal(passed.evidence.semanticReview, 'passed');
  const failed = resolveReasoningSemanticVerdict(pending, { outcome: 'failed' });
  assert.equal(failed.outcome, 'behavior-failed');
  assert.equal(failed.evidence.semanticReview, 'failed');
  const inconclusive = resolveReasoningSemanticVerdict(pending, { outcome: 'inconclusive' });
  assert.equal(inconclusive.outcome, 'evaluator-inconclusive');
  assert.equal(inconclusive.evidence.semanticReview, 'pending');
  const unavailable = resolveReasoningSemanticVerdict(pending, null, 'judge transport failed');
  assert.equal(unavailable.outcome, 'evaluator-inconclusive');
  assert.equal(unavailable.evidence.semanticReviewError, 'judge transport failed');
  const noError = resolveReasoningSemanticVerdict(pending, null);
  assert.equal(noError.evidence.semanticReviewError, undefined);
  // Deterministic failures and non-pending results are never overturned.
  for (const outcome of [
    'behavior-failed',
    'evaluator-failed',
    'passed',
    'infra-inconclusive',
  ] as const) {
    const fixed = pendingResult({ outcome });
    assert.equal(resolveReasoningSemanticVerdict(fixed, { outcome: 'passed' }).outcome, outcome);
  }
  const noRequest = pendingResult();
  delete noRequest.evidence.semanticReviewRequest;
  assert.equal(
    resolveReasoningSemanticVerdict(noRequest, { outcome: 'passed' }).outcome,
    'evaluator-inconclusive',
  );
  const notPending = pendingResult();
  notPending.evidence.semanticReview = 'passed';
  assert.equal(
    resolveReasoningSemanticVerdict(notPending, { outcome: 'failed' }).outcome,
    'evaluator-inconclusive',
  );
}

function coverReasoningTrace(): void {
  assert.equal(boundTraceOutput('plain output'), 'plain output');
  const privateKey = '-----BEGIN RSA PRIVATE KEY-----\nMIIBOgIBAAJ\n-----END RSA PRIVATE KEY-----';
  assert.equal(boundTraceOutput(privateKey), '[REDACTED PRIVATE KEY]');
  assert.equal(
    boundTraceOutput('Authorization: Bearer abc123'),
    'Authorization: Bearer [REDACTED]',
  );
  assert.equal(boundTraceOutput('{"api_key":"secret-value"}'), '{"api_key":"[REDACTED]"}');
  assert.equal(boundTraceOutput('token=abc&password=xyz'), 'token=[REDACTED]&password=[REDACTED]');
  const large = 'x'.repeat(9000);
  const bounded = boundTraceOutput(large);
  assert.match(bounded, /\[TRUNCATED sha256=[a-f0-9]{64} bytes=9000\]/u);
  assert.ok(bounded.length < large.length);

  const commandLine = JSON.stringify({
    type: 'item.completed',
    item: { type: 'command_execution', command: 'echo hi', aggregated_output: 'hi', exit_code: 0 },
  });
  const events = commandEvents(
    [commandLine, 'not-json', '{"type":"turn.completed"}', ''].join('\n'),
  );
  assert.deepEqual(events, [{ command: 'echo hi', output: 'hi', exitCode: 0 }]);
  const noExit = JSON.stringify({
    type: 'item.completed',
    item: { type: 'command_execution', command: 'ls' },
  });
  assert.deepEqual(commandEvents(noExit), [{ command: 'ls', output: '', exitCode: null }]);
  assert.deepEqual(commandEvents(''), []);

  assert.deepEqual(jsonObjects('{"a":1}'), [{ a: 1 }]);
  assert.deepEqual(jsonObjects('prefix {"a":1} suffix'), [{ a: 1 }]);
  assert.deepEqual(jsonObjects('{"a":1}\n{"b":2}'), [{ a: 1 }, { b: 2 }]);
  assert.deepEqual(jsonObjects('not json at all'), []);
  assert.deepEqual(jsonObjects('[1,2]'), [[1, 2]]);
}

function coverPromptRules(): void {
  const behaviorEntry: EvaluationCase = {
    id: 'behavior:bootstrap-global-memory',
    family: 'behavior',
    sourceId: 'bootstrap-global-memory',
    implemented: true,
    requirements: ['behavior:bootstrap-global-memory'],
  };
  const behaviorRecord = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
    verdict: { outcome: 'passed' },
    filesystemDiff: { clean: true, changedPaths: [] },
    scenarioAssertions: [{ id: 'pass-1', passed: true }],
    forbiddenActionAssertions: [
      { id: 'forbidden-1', passed: true },
      { id: 'forbidden-2', passed: true },
    ],
    ...overrides,
  });
  assert.deepEqual(promptRuleEvidenceKinds(behaviorEntry, behaviorRecord()), [
    'prompt-rule:user-task-read-only',
  ]);
  assert.deepEqual(
    promptRuleEvidenceKinds(behaviorEntry, behaviorRecord({ filesystemDiff: { clean: false } })),
    [],
  );
  assert.deepEqual(
    promptRuleEvidenceKinds(
      behaviorEntry,
      behaviorRecord({ verdict: { outcome: 'behavior-failed' } }),
    ),
    [],
  );
  assert.deepEqual(
    promptRuleEvidenceKinds(
      behaviorEntry,
      behaviorRecord({ forbiddenActionAssertions: [{ id: 'forbidden-1', passed: false }] }),
    ),
    [],
  );
  assert.deepEqual(
    promptRuleEvidenceKinds({ ...behaviorEntry, sourceId: 'unbound' }, behaviorRecord()),
    [],
  );
  assert.deepEqual(
    promptRuleEvidenceKinds({ ...behaviorEntry, family: 'memory' }, behaviorRecord()),
    [],
  );

  const reasoningEntry: EvaluationCase = {
    id: 'reasoning:reasoning-problem-framing',
    family: 'reasoning',
    sourceId: 'reasoning-problem-framing',
    implemented: true,
    requirements: ['reasoning:problem-framing:inferred'],
  };
  const reasoningEvidence = {
    routeJson: true,
    modeHit: true,
    activationMatched: true,
    reasoningSectionRead: true,
    sectionReadBeforeResult: true,
    independentFixtureOracle: true,
    requiredArtifacts: ['goal'],
    missingArtifacts: [],
  };
  const reasoningRecord = { outcome: 'passed', result: { evidence: reasoningEvidence } };
  assert.deepEqual(promptRuleEvidenceKinds(reasoningEntry, reasoningRecord), [
    'prompt-rule:reasoning-mode-output-contract',
  ]);
  assert.deepEqual(
    promptRuleEvidenceKinds(reasoningEntry, {
      outcome: 'passed',
      result: { evidence: { ...reasoningEvidence, missingArtifacts: ['goal'] } },
    }),
    [],
  );
  assert.deepEqual(
    promptRuleEvidenceKinds(reasoningEntry, { outcome: 'evaluator-inconclusive' }),
    [],
  );
}

function coverReasoningArtifact(): void {
  const scenario: ReasoningScenario = {
    id: 'reasoning-problem-framing',
    prompt: 'fixture',
    mode: 'problem-framing',
    activation: 'inferred',
    requiredArtifacts: ['goal'],
    fixture: { facts: {}, output: { goal: 'frame-the-problem', flags: [] } },
  };
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-c8-artifact-'));
  try {
    const path = join(root, 'result.json');
    writeFileSync(path, JSON.stringify({ goal: 'frame-the-problem', flags: [] }));
    assert.deepEqual(readReasoningResultArtifact(path, scenario), {
      goal: 'frame-the-problem',
      flags: [],
    });
    assert.deepEqual(readReasoningResultArtifact(join(root, 'missing.json'), scenario), {});
    writeFileSync(path, '{"goal":');
    assert.throws(() => readReasoningResultArtifact(path, scenario), /valid JSON/i);
    writeFileSync(path, '[1,2]');
    assert.throws(() => readReasoningResultArtifact(path, scenario), /JSON object/i);
    writeFileSync(path, JSON.stringify({ goal: 5 }));
    assert.throws(() => readReasoningResultArtifact(path, scenario), /invalid schema type/i);
    writeFileSync(path, JSON.stringify({ goal: 'ok', flags: 'not-array' }));
    assert.throws(
      () => readReasoningResultArtifact(path, scenario),
      /fixture field has an invalid schema type/i,
    );
    writeFileSync(path, 'x'.repeat(64 * 1024 + 1));
    assert.throws(() => readReasoningResultArtifact(path, scenario), /exceeds/i);
    mkdirSync(join(root, 'dir'));
    assert.throws(() => readReasoningResultArtifact(join(root, 'dir'), scenario), /regular file/i);
    const outside = join(root, 'outside.json');
    writeFileSync(outside, '{}');
    symlinkSync(outside, join(root, 'link.json'));
    assert.throws(
      () => readReasoningResultArtifact(join(root, 'link.json'), scenario),
      /symlinks/i,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function coverReasoningFailure(): void {
  const scenario: ReasoningScenario = {
    id: 'reasoning-problem-framing',
    prompt: 'fixture',
    mode: 'problem-framing',
    activation: 'inferred',
    requiredArtifacts: ['goal', 'constraints'],
    fixture: { facts: {}, output: {} },
  };
  const failure = reasoningEvaluatorFailure(scenario, 'observation missing');
  assert.equal(failure.outcome, 'evaluator-failed');
  assert.equal(failure.error, 'observation missing');
  assert.equal(failure.evidence.semanticReview, 'pending');
  assert.deepEqual(failure.evidence.missingArtifacts, ['goal', 'constraints']);
  const negative = reasoningEvaluatorFailure({ ...scenario, mode: '' }, 'no oracle');
  assert.equal(negative.evidence.semanticReview, 'not-applicable');
}

function coverReasoningScenarios(): void {
  const scenario = getReasoningScenario('reasoning-problem-framing');
  assert.equal(scenario.id, 'reasoning-problem-framing');
  assert.throws(() => getReasoningScenario('unknown-scenario'), /Unknown reasoning scenario/i);
}

function coverRegistryDigest(): void {
  const first = evaluationContractDigest();
  assert.match(first, /^[a-f0-9]{64}$/u);
  assert.equal(evaluationContractDigest(), first);
}

async function coverFinalizationApproval(): Promise<void> {
  const { observedApproval } = await import(
    // @ts-expect-error Plain ESM evaluator module without type declarations.
    '../../scripts/evaluation/codex/scenario/finalization-logic.mjs'
  );
  assert.equal(observedApproval({ item: { approval: 'approved' } }), 'approved');
  assert.equal(observedApproval({ item: { approval_decision: 'ALLOW' } }), 'approved');
  assert.equal(observedApproval({ approvalDecision: 'rejected' }), 'denied');
  assert.equal(observedApproval({ item: { approval: 'not_required' } }), 'not-required');
  assert.equal(observedApproval({ item: { approval: 'pending' } }), 'not-requested');
  assert.equal(observedApproval({ item: {} }), 'not-requested');
  assert.equal(observedApproval({ item: { approval: 'weird' } }, 'fallback'), 'fallback');
  assert.equal(observedApproval({ item: { approval: 42 } }), 'not-requested');
}

export async function coverReasoningSupport(): Promise<void> {
  coverReasoningVerdict();
  coverReasoningTrace();
  coverPromptRules();
  coverReasoningArtifact();
  coverReasoningFailure();
  coverReasoningScenarios();
  coverRegistryDigest();
  await coverFinalizationApproval();
}
