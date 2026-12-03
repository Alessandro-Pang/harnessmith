import assert from 'node:assert/strict';
import { test } from 'vitest';
import { classifyEvaluatorProcessResult } from '../../../runner/evaluator-process.js';

function classify(summary: Record<string, unknown>) {
  return classifyEvaluatorProcessResult(
    { isCanceled: false, exitCode: 0, stdout: `${JSON.stringify(summary)}\n` },
    { scenarioId: 'reasoning-test' },
  );
}

test('suite classification preserves evidence-specific inconclusive termination', () => {
  assert.deepEqual(
    classify({
      scenarioId: 'reasoning-test',
      outcome: 'evaluator-inconclusive',
      termination: 'evidence-inconclusive',
    }),
    { outcome: 'evaluator-inconclusive', termination: 'evidence-inconclusive' },
  );
  assert.deepEqual(
    classify({
      scenarioId: 'reasoning-test',
      outcome: 'evaluator-inconclusive',
      termination: 'semantic-review-required',
    }),
    { outcome: 'evaluator-inconclusive', termination: 'semantic-review-required' },
  );
  assert.deepEqual(classify({ scenarioId: 'reasoning-test', outcome: 'evaluator-inconclusive' }), {
    outcome: 'evaluator-inconclusive',
    termination: 'semantic-review-required',
  });
});
