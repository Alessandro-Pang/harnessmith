import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import { temporaryDirectory } from '../../__tests__/run-fixture.js';
import { createScenarioExecutor } from '../scenario-process.js';

async function executeSummary(directory: string, termination: string) {
  const scenarioProcess = join(directory, `scenario-${termination}.mjs`);
  writeFileSync(
    scenarioProcess,
    `process.stdout.write(JSON.stringify({ scenarioId: process.argv[2], outcome: 'evaluator-inconclusive', termination: ${JSON.stringify(termination)} }) + '\\n');\n`,
  );
  return createScenarioExecutor({
    packageArtifact: join(directory, 'candidate.tgz'),
    outputDir: join(directory, `runs-${termination}`),
    model: 'gpt-5.6-sol',
    scenarioBudgetMs: 900_000,
    matrixBudgetMs: 3_600_000,
    maxOutputBytes: 1_048_576,
    hostVersion: 'codex-cli 1.2.3',
    scenarioEntry: scenarioProcess,
  })({
    scenarioId: 'machine-error-contract',
    attempt: 1,
    maxAttempts: 2,
    deadlineMs: Date.now() + 900_000,
    signal: new AbortController().signal,
  });
}

test('an inconclusive termination no Judge can resolve survives the scenario process', async () => {
  const directory = temporaryDirectory();

  assert.deepEqual(await executeSummary(directory, 'evidence-inconclusive'), {
    outcome: 'evaluator-inconclusive',
    termination: 'evidence-inconclusive',
  });
  assert.deepEqual(await executeSummary(directory, 'semantic-review-required'), {
    outcome: 'evaluator-inconclusive',
    termination: 'semantic-review-required',
  });
  assert.deepEqual(await executeSummary(directory, 'completed'), {
    outcome: 'evaluator-failed',
    termination: 'evaluator-failure',
  });
});
