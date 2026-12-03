import assert from 'node:assert/strict';
import { test } from 'vitest';
import type { ReasoningResult } from '../reasoning-types.js';
import { reasoningExecutionTermination } from '../reasoning-verdict.js';

function result(evidence: Record<string, unknown>): ReasoningResult {
  return { id: 'reasoning-test', outcome: 'evaluator-inconclusive', evidence } as ReasoningResult;
}

test('reasoning termination distinguishes contaminated evidence from pending review', () => {
  assert.equal(
    reasoningExecutionTermination(result({ isolation: { contaminated: true } })),
    'evidence-inconclusive',
  );
  assert.equal(
    reasoningExecutionTermination(result({ resultWriteUncertain: true })),
    'evidence-inconclusive',
  );
  assert.equal(
    reasoningExecutionTermination(result({ semanticReview: 'pending' })),
    'semantic-review-required',
  );
});
