import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { test } from 'vitest';
import { repositoryRoot } from '../../../records/eval-fingerprint.js';

/**
 * Runs the bounded claude-turns/adapter checks in a `node --import tsx`
 * subprocess so the c8 scripts coverage run measures the exercised source with
 * the same transform as the other CLI subprocesses. Uses a fake fixture and an
 * injected transport; no real model, network, or git runs.
 */
test('claude turn session mechanics and adapter dispatch stay bounded', () => {
  const driver = join(
    repositoryRoot,
    'packages/evaluation/src/adapters/claude/__tests__/claude-turns-coverage-driver.ts',
  );
  const result = spawnSync(process.execPath, ['--import', 'tsx', driver], {
    cwd: repositoryRoot,
    encoding: 'utf8',
    timeout: 120_000,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /OK claude-turns-coverage/u);
});
