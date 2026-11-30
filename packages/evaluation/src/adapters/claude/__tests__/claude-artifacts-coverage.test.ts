import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { test } from 'vitest';
import { repositoryRoot } from '../../../records/eval-fingerprint.js';

/**
 * Runs the bounded pure-function checks in a `node --import tsx` subprocess so
 * the c8 scripts coverage run measures the exercised source with the same
 * transform as the other CLI subprocesses. The driver never calls a model,
 * touches the network, or runs repository git operations.
 */
test('claude artifact/environment/outcome/core pure functions stay bounded and fail closed', () => {
  const driver = join(
    repositoryRoot,
    'packages/evaluation/src/adapters/claude/__tests__/claude-artifacts-coverage-driver.ts',
  );
  const result = spawnSync(process.execPath, ['--import', 'tsx', driver], {
    cwd: repositoryRoot,
    encoding: 'utf8',
    timeout: 60_000,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /OK claude-artifacts-coverage/u);
});
