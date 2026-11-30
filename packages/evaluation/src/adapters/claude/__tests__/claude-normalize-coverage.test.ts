import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { test } from 'vitest';
import { repositoryRoot } from '../../../records/eval-fingerprint.js';

/**
 * Runs the bounded claude-normalize checks in a `node --import tsx` subprocess so the
 * c8 scripts coverage run measures the exercised source with the same transform
 * as the other CLI subprocesses. No real model, network, or repository git runs.
 */
test('claude-normalize pure/fixture functions stay bounded and fail closed', () => {
  const driver = join(
    repositoryRoot,
    'packages/evaluation/src/adapters/claude/__tests__/claude-normalize-coverage-driver.ts',
  );
  const result = spawnSync(process.execPath, ['--import', 'tsx', driver], {
    cwd: repositoryRoot,
    encoding: 'utf8',
    timeout: 120_000,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /OK claude-normalize-coverage/u);
});
