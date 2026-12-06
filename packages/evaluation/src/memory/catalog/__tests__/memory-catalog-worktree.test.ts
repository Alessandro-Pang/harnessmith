import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import { repositoryRoot } from '../../../support/repository-root.js';
import { readMemoryScenario, worktreeMemoryScenario } from '../memory-catalog.js';

const catalog = JSON.parse(
  readFileSync(
    join(repositoryRoot, 'packages/evaluation/catalog/memory/scenarios.v1.json'),
    'utf8',
  ),
) as { scenarios: Array<{ id: string }> };

test('memory scenarios come from the evaluator repository catalog', () => {
  for (const { id } of catalog.scenarios) {
    assert.deepEqual(worktreeMemoryScenario(repositoryRoot, id), readMemoryScenario(catalog, id));
  }
});

test('an unknown memory scenario fails closed', () => {
  assert.throws(
    () => worktreeMemoryScenario(repositoryRoot, 'no-such-scenario'),
    /Unknown memory scenario: no-such-scenario/,
  );
});
