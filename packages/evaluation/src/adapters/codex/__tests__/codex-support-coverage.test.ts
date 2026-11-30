import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { test } from 'vitest';
import { repositoryRoot } from '../../../records/eval-fingerprint.js';

/**
 * Runs the bounded codex-support checks in a `node --import tsx` subprocess so
 * the c8 scripts coverage run measures the exercised source with the same
 * transform as the other CLI subprocesses. No model/network/git runs.
 */
test('codex memory payload compatibility and checkpoint idempotency proofs fail closed', () => {
  const driver = join(
    repositoryRoot,
    'packages/evaluation/src/adapters/codex/__tests__/codex-support-coverage-driver.ts',
  );
  const result = spawnSync(process.execPath, ['--import', 'tsx', driver], {
    cwd: repositoryRoot,
    encoding: 'utf8',
    timeout: 120_000,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /OK codex-support-coverage/u);
});
