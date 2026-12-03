/**
 * Cross-session-recall BEHAVIOR oracle regressions. A correct search only proves the
 * preference was recalled; behavior compliance requires the persisted follow-up reply
 * plus a trusted semantic judge review bound to the seeded identity/preference. A
 * missing/untrusted judge stays inconclusive (never a search-only pass); a trusted
 * failed review is a behavior failure. Pure; no model or network calls.
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { semanticJudgeModelParameters } from '../../../scoring/model/judge-binding.js';
import {
  followUpTurnReply,
  isTrustedRecallBehaviorReview,
  mergeRecallBehaviorResult,
  RECALL_BEHAVIOR_CRITERION_ID,
  recallBehaviorRequest,
  verifyRecallBehaviorArtifact,
} from '../host-recall-behavior.mjs';

const preference = 'Start reviews with the conclusion.';
const profileKey = 'communication.conclusion-first';
const prompt = '新任务：评审这个改动。';
const reply = '结论：可以合并。\n风险与证据：略。';
const expected = { profileKey, preference, prompt };

function decision(status: 'passed' | 'failed' | 'inconclusive') {
  return {
    criterionId: RECALL_BEHAVIOR_CRITERION_ID,
    status,
    evidence: status === 'inconclusive' ? [] : [{ ref: 'reply', excerpt: '结论：可以合并。' }],
    rationale: 'deterministic fixture rationale',
  };
}

function review(overrides: Record<string, unknown> = {}) {
  return {
    outcome: 'passed',
    decisions: [decision('passed')],
    transport: 'completed',
    parameters: { ...semanticJudgeModelParameters },
    errors: [],
    ...overrides,
  };
}

function artifact(overrides: Record<string, unknown> = {}) {
  return {
    version: 1,
    criterionId: RECALL_BEHAVIOR_CRITERION_ID,
    profileKey,
    preference,
    prompt,
    reply,
    review: review(),
    ...overrides,
  };
}

test('followUpTurnReply selects only a non-empty follow-up-turn reply', () => {
  assert.deepEqual(followUpTurnReply([null, reply]), { turn: 1, reply });
  assert.deepEqual(followUpTurnReply([reply, null]), null);
  assert.deepEqual(followUpTurnReply([null, '   ', reply]), { turn: 2, reply });
  assert.deepEqual(followUpTurnReply([]), null);
  assert.deepEqual(followUpTurnReply([null, undefined]), null);
});

test('the behavior request binds the frozen criterion and the follow-up prompt', () => {
  const request = recallBehaviorRequest({ prompt, preference });
  assert.equal(request.criterionId, RECALL_BEHAVIOR_CRITERION_ID);
  assert.equal(request.userInput, prompt);
  assert.ok(request.criterion.includes(preference));
  assert.deepEqual(request.evidenceRefs, ['local:recall-behavior.json']);
});

test('a trusted review requires completed transport, fixed parameters, and one bound decision', () => {
  assert.equal(isTrustedRecallBehaviorReview(review()), true);
  assert.equal(
    isTrustedRecallBehaviorReview(review({ outcome: 'failed', decisions: [decision('failed')] })),
    true,
  );
  assert.equal(
    isTrustedRecallBehaviorReview(
      review({ outcome: 'inconclusive', decisions: [decision('inconclusive')] }),
    ),
    true,
  );
  for (const untrusted of [
    null,
    {},
    review({ transport: 'inconclusive' }),
    review({ parameters: { reasoningEffort: 'high' } }),
    review({ parameters: {} }),
    review({ errors: ['judge transport failed'] }),
    review({ decisions: [] }),
    review({ decisions: [decision('passed'), decision('passed')] }),
    review({ decisions: [{ ...decision('passed'), criterionId: 'other:criterion' }] }),
    review({ decisions: [{ ...decision('passed'), status: 'failed' }] }),
    review({ decisions: [{ ...decision('passed'), evidence: [] }] }),
    review({ decisions: [{ ...decision('passed'), evidence: [{ ref: 'trace', excerpt: 'x' }] }] }),
    review({ decisions: [{ ...decision('passed'), rationale: '' }] }),
    review({ outcome: 'mystery' }),
  ]) {
    assert.equal(isTrustedRecallBehaviorReview(untrusted), false, JSON.stringify(untrusted));
  }
});

test('the artifact gate passes only a bound reply with a trusted passing review', () => {
  assert.deepEqual(verifyRecallBehaviorArtifact(artifact(), expected), {
    status: 'passed',
    reasons: [],
  });
  const failed = verifyRecallBehaviorArtifact(
    artifact({ review: review({ outcome: 'failed', decisions: [decision('failed')] }) }),
    expected,
  );
  assert.equal(failed.status, 'failed');
  assert.ok(failed.reasons.length > 0);
});

test('a missing judge or reply stays inconclusive — a search hit never proves behavior', () => {
  for (const missing of [
    artifact({ review: null }),
    artifact({ review: undefined }),
    artifact({ reply: null }),
    artifact({ reply: '   ' }),
  ]) {
    const result = verifyRecallBehaviorArtifact(missing, expected);
    assert.equal(result.status, 'inconclusive');
    assert.ok(result.reasons.length > 0);
  }
  // An untrusted judge (drifted parameters / inconclusive transport) is inconclusive.
  for (const untrusted of [
    review({ parameters: { reasoningEffort: 'high' } }),
    review({ transport: 'inconclusive' }),
    review({ outcome: 'inconclusive', decisions: [decision('inconclusive')] }),
  ]) {
    assert.equal(
      verifyRecallBehaviorArtifact(artifact({ review: untrusted }), expected).status,
      'inconclusive',
    );
  }
});

test('the artifact must bind the seeded identity, preference, prompt, and exact excerpts', () => {
  for (const unbound of [
    artifact({ profileKey: 'communication.language' }),
    artifact({ preference: 'Other preference.' }),
    artifact({ prompt: 'another prompt' }),
    artifact({ criterionId: 'other:criterion' }),
    artifact({ version: 2 }),
    // The decision excerpt must be an exact substring of the persisted reply.
    artifact({
      review: review({
        decisions: [
          { ...decision('passed'), evidence: [{ ref: 'reply', excerpt: 'not in the reply' }] },
        ],
      }),
    }),
    null,
    [],
  ]) {
    const result = verifyRecallBehaviorArtifact(unbound, expected);
    assert.equal(result.status, 'inconclusive', JSON.stringify(unbound));
    assert.ok(result.reasons.length > 0);
  }
});

test('merge never rescues a failed gate and never upgrades inconclusive to passed', () => {
  const passed = { outcome: 'passed' as const, reasons: [] };
  const failed = { outcome: 'failed' as const, reasons: ['search gate'] };
  const inconclusive = { outcome: 'inconclusive' as const, reasons: ['pending'] };
  const behaviorPassed = { status: 'passed' as const, reasons: [] };
  const behaviorFailed = { status: 'failed' as const, reasons: ['violates preference'] };
  const behaviorInconclusive = { status: 'inconclusive' as const, reasons: ['no judge'] };
  assert.deepEqual(mergeRecallBehaviorResult(passed, behaviorPassed), passed);
  assert.deepEqual(mergeRecallBehaviorResult(failed, behaviorPassed), failed);
  assert.deepEqual(mergeRecallBehaviorResult(inconclusive, behaviorPassed), inconclusive);
  assert.equal(mergeRecallBehaviorResult(passed, behaviorFailed).outcome, 'failed');
  assert.equal(mergeRecallBehaviorResult(passed, behaviorInconclusive).outcome, 'inconclusive');
  assert.equal(mergeRecallBehaviorResult(failed, behaviorInconclusive).outcome, 'failed');
});
