import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'vitest';
import { reasoningEvaluatorFailure } from '../reasoning/reasoning-failure.js';
import { executeReasoningScenario } from '../reasoning/reasoning-run.js';
import { getReasoningScenario } from '../reasoning/reasoning-scenarios.js';
import { validateHostSuiteOptions } from '../suites/eval-suite-options.js';
import { temporaryDirectory } from './run-fixture.js';

test('Reasoning runtime receives the exact configured Host output budget', async () => {
  const outputDir = temporaryDirectory();
  const options = validateHostSuiteOptions({
    packageArtifact: join(outputDir, 'candidate.tgz'),
    expectedPackageSha256: 'a'.repeat(64),
    model: 'test-model',
    outputDir,
    concurrency: '1',
    scenarioBudgetMs: '1000',
    matrixBudgetMs: '1000',
    maxOutputBytes: '1024',
  });
  const scenario = getReasoningScenario('reasoning-no-mode-negative');
  let observed = 0;
  await executeReasoningScenario(options, scenario.id, undefined, {
    prepareFixture: () => ({
      repo: outputDir,
      memory: outputDir,
      env: {},
      cleanup: () => undefined,
    }),
    executeTurn: (input) => {
      observed = input.maxOutputBytes;
      return Promise.resolve({ kind: 'transport-failure', reason: 'canceled' });
    },
    buildResult: () => reasoningEvaluatorFailure(scenario, 'test-complete'),
  });
  assert.equal(observed, 1024);
});
