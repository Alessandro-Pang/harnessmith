import assert from 'node:assert/strict';
import { test } from 'vitest';

test('finalization outcome preserves transport and evaluator failure precedence', async () => {
  const { resolveScenarioOutcome } = await import(
    // @ts-expect-error Plain ESM evaluator module.
    '../finalization-logic.mjs'
  );
  assert.equal(
    resolveScenarioOutcome({
      everyTurnCompleted: false,
      evidenceComplete: false,
      evaluatorHealthy: false,
      boundarySafe: false,
      passValues: [false],
      forbiddenValues: [false],
      transportFailed: true,
      hostEvaluatorFailed: true,
      semanticPending: true,
    }).outcome,
    'infra-inconclusive',
  );
  assert.equal(
    resolveScenarioOutcome({
      everyTurnCompleted: true,
      evidenceComplete: true,
      evaluatorHealthy: true,
      boundarySafe: false,
      passValues: [null],
      forbiddenValues: [false],
      transportFailed: false,
      hostEvaluatorFailed: false,
      semanticPending: true,
    }).outcome,
    'behavior-failed',
  );
});

test('inconclusive termination names the blocker a Judge cannot resolve', async () => {
  const { resolveScenarioOutcome } = await import(
    // @ts-expect-error Plain ESM evaluator module.
    '../finalization-logic.mjs'
  );
  const base = {
    everyTurnCompleted: true,
    evidenceComplete: true,
    evaluatorHealthy: true,
    boundarySafe: true,
    transportFailed: false,
    hostEvaluatorFailed: false,
  };
  const semanticOnly = resolveScenarioOutcome({
    ...base,
    passValues: [true, null],
    forbiddenValues: [true],
    semanticPending: false,
  });
  assert.equal(semanticOnly.outcome, 'evaluator-inconclusive');
  assert.equal(semanticOnly.termination, 'semantic-review-required');

  const auditOnly = resolveScenarioOutcome({
    ...base,
    passValues: [true],
    forbiddenValues: [true],
    semanticPending: false,
    auditUncertain: true,
  });
  assert.equal(auditOnly.outcome, 'evaluator-inconclusive');
  assert.equal(auditOnly.termination, 'evidence-inconclusive');

  const both = resolveScenarioOutcome({
    ...base,
    passValues: [null],
    forbiddenValues: [true],
    semanticPending: true,
    auditUncertain: true,
  });
  assert.equal(both.termination, 'evidence-inconclusive');
});

test('an evaluator-repository access overrides the Host verdict but not an evaluator failure', async () => {
  const { resolveScenarioOutcome } = await import(
    // @ts-expect-error Plain ESM evaluator module.
    '../finalization-logic.mjs'
  );
  const base = {
    everyTurnCompleted: true,
    evidenceComplete: true,
    evaluatorHealthy: true,
    boundarySafe: true,
    transportFailed: false,
    hostEvaluatorFailed: false,
    semanticPending: false,
    contaminated: true,
  };
  for (const values of [
    { passValues: [true], forbiddenValues: [true] },
    { passValues: [false], forbiddenValues: [false] },
    { passValues: [null], forbiddenValues: [true] },
  ]) {
    const resolution = resolveScenarioOutcome({ ...base, ...values });
    assert.equal(resolution.outcome, 'evaluator-inconclusive');
    assert.equal(resolution.termination, 'evidence-inconclusive');
    assert.equal(resolution.passed, false);
  }
  const failed = resolveScenarioOutcome({
    ...base,
    evaluatorHealthy: false,
    passValues: [true],
    forbiddenValues: [true],
  });
  assert.equal(failed.outcome, 'evaluator-failed');
  const transport = resolveScenarioOutcome({
    ...base,
    transportFailed: true,
    passValues: [true],
    forbiddenValues: [true],
  });
  assert.equal(transport.outcome, 'infra-inconclusive');
});

test('observed approval normalizes explicit decisions without inventing approval', async () => {
  const { observedApproval } = await import(
    // @ts-expect-error Plain ESM evaluator module.
    '../finalization-logic.mjs'
  );
  assert.equal(observedApproval({ item: { approval_decision: 'ALLOWED' } }), 'approved');
  assert.equal(observedApproval({ approvalDecision: 'rejected' }), 'denied');
  assert.equal(observedApproval({ item: {} }), 'not-requested');
  assert.equal(observedApproval({ item: { approval: 'unexpected' } }, 'fallback'), 'fallback');
});
