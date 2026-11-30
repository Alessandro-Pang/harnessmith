import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { test } from 'vitest';
import { repositoryRoot } from '../../records/eval-fingerprint.js';

/**
 * Runs the bounded codex reasoning-support checks in a `node --import tsx`
 * subprocess so the c8 scripts coverage run measures the exercised source with
 * the same transform as the other CLI subprocesses. No model/network/git runs.
 */
test('codex reasoning failure records and bounded artifact reads fail closed', () => {
  const driver = join(
    repositoryRoot,
    'packages/evaluation/src/reasoning/__tests__/reasoning-support-coverage-driver.ts',
  );
  const result = spawnSync(process.execPath, ['--import', 'tsx', driver], {
    cwd: repositoryRoot,
    encoding: 'utf8',
    timeout: 120_000,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /OK reasoning-support-coverage/u);
});
