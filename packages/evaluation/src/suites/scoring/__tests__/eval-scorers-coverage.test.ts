import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { test } from 'vitest';
import { repositoryRoot } from '../../../records/eval-fingerprint.js';

/**
 * Runs the bounded eval-scorers checks in a `node --import tsx` subprocess so the
 * c8 scripts coverage run measures the exercised source with the same transform
 * as the other CLI subprocesses. No real model, network, or repository git runs.
 */
test('eval-scorers independent scoring/suite contracts stay fail-closed', () => {
  const driver = join(
    repositoryRoot,
    'packages/evaluation/src/suites/scoring/__tests__/eval-scorers-coverage-driver.ts',
  );
  const result = spawnSync(process.execPath, ['--import', 'tsx', driver], {
    cwd: repositoryRoot,
    encoding: 'utf8',
    timeout: 180_000,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /OK eval-scorers-coverage/u);
});

test('eval-reasoning-scorer independent trace recomputation stays fail-closed', () => {
  const driver = join(
    repositoryRoot,
    'packages/evaluation/src/suites/scoring/__tests__/eval-reasoning-scorer-coverage-driver.ts',
  );
  const result = spawnSync(process.execPath, ['--import', 'tsx', driver], {
    cwd: repositoryRoot,
    encoding: 'utf8',
    timeout: 180_000,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /OK eval-reasoning-scorer-coverage/u);
});

test('eval-reasoning-no-mode scorer recomputes the fixture oracle from persisted bytes', () => {
  const driver = join(
    repositoryRoot,
    'packages/evaluation/src/suites/scoring/__tests__/eval-reasoning-no-mode-coverage-driver.ts',
  );
  const result = spawnSync(process.execPath, ['--import', 'tsx', driver], {
    cwd: repositoryRoot,
    encoding: 'utf8',
    timeout: 180_000,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /OK eval-reasoning-no-mode-coverage/u);
});
