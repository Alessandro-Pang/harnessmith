import assert from 'node:assert/strict';
import { test } from 'vitest';
import { temporaryDirectory } from '../../../__tests__/run-fixture.js';
import type { HostEvalScenarioResult } from '../../../planning/eval-runner.js';
import type { EvaluationCase } from '../../registry/eval-suite-registry.js';
import { bindCaseEvidence } from '../eval-suite-evidence.js';

test('declared evaluator-inconclusive cases do not require a nonexistent evidence directory', () => {
  const entry: EvaluationCase = {
    id: 'behavior:memory-autopilot-unprompted',
    family: 'behavior',
    sourceId: 'memory-autopilot-unprompted',
    implemented: true,
    requirements: ['behavior:memory-autopilot-unprompted'],
  };
  const result: HostEvalScenarioResult = {
    scenarioId: entry.id,
    outcome: 'evaluator-inconclusive',
    termination: 'semantic-review-required',
    attempts: 1,
    transportFailures: 0,
  };

  assert.deepEqual(
    bindCaseEvidence(
      temporaryDirectory(),
      entry,
      result,
      'a'.repeat(64),
      'fixture-model',
      'opencode',
    ),
    result,
  );
});

test('suite-owned unsupported results with zero host attempts rebind unchanged', () => {
  const entry: EvaluationCase = {
    id: 'behavior:memory-autopilot-unprompted',
    family: 'behavior',
    sourceId: 'memory-autopilot-unprompted',
    implemented: true,
    requirements: ['behavior:memory-autopilot-unprompted'],
  };
  const result: HostEvalScenarioResult = {
    scenarioId: entry.id,
    outcome: 'evaluator-inconclusive',
    termination: 'semantic-review-required',
    attempts: 0,
    transportFailures: 0,
  };

  assert.deepEqual(
    bindCaseEvidence(
      temporaryDirectory(),
      entry,
      result,
      'a'.repeat(64),
      'fixture-model',
      'opencode',
    ),
    result,
  );
});
