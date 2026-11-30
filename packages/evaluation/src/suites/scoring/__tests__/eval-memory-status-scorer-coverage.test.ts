import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { test } from 'vitest';
import { repositoryRoot } from '../../../records/eval-fingerprint.js';

/**
 * Runs the bounded status-scorer checks in a `node --import tsx` subprocess so
 * the c8 scripts coverage run measures the exercised source with the same
 * transform as the other CLI subprocesses. No real model, network, or git runs.
 */
test('independent Memory scorer re-derives status verdicts from persisted command evidence', () => {
  const driver = join(
    repositoryRoot,
    'packages/evaluation/src/suites/scoring/__tests__/eval-memory-status-scorer-coverage-driver.ts',
  );
  const result = spawnSync(process.execPath, ['--import', 'tsx', driver], {
    cwd: repositoryRoot,
    encoding: 'utf8',
    timeout: 180_000,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /OK eval-memory-status-scorer-coverage/u);
});
