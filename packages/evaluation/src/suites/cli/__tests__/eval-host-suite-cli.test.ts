import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { test } from 'vitest';
import { repositoryRoot } from '../../../records/eval-fingerprint.js';

const entry = join(repositoryRoot, 'packages/evaluation/src/suites/cli/eval-host-suite.ts');

function runHostSuite(args: string[]) {
  return spawnSync(process.execPath, ['--import', 'tsx', entry, ...args], {
    cwd: repositoryRoot,
    encoding: 'utf8',
    timeout: 30_000,
  });
}

const requiredArgs = [
  '--package-artifact',
  '/tmp/candidate.tgz',
  '--expected-package-sha256',
  'a'.repeat(64),
  '--model',
  'gpt-5.6-sol',
  '--output-dir',
  '/tmp/new-evidence',
];

test('eval:host CLI exposes the host selector and the bounded execution contract', () => {
  const result = runHostSuite(['--help']);
  assert.equal(result.status, 0, result.stderr);
  for (const flag of [
    '--host',
    '--package-artifact',
    '--expected-package-sha256',
    '--model',
    '--concurrency',
    '--scenario-budget-ms',
    '--matrix-budget-ms',
    '--max-output-bytes',
    '--output-dir',
  ]) {
    assert.match(result.stdout, new RegExp(flag));
  }
});

test('eval:host tolerates the separator forwarded by pnpm run', () => {
  const result = runHostSuite(['--', '--help']);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /--host/);
});

test('eval:host rejects an unregistered host adapter without launching any host', () => {
  const result = runHostSuite(['--host', 'not-a-host', ...requiredArgs]);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /Unknown host adapter: not-a-host/);
});

test('eval:host requires an explicit host selection', () => {
  const result = runHostSuite(requiredArgs);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /--host/);
});

test('eval:host keeps the shared execution bounds for a registered host', () => {
  const result = runHostSuite([
    '--host',
    'codex',
    '--package-artifact',
    '/tmp/candidate.tgz',
    '--expected-package-sha256',
    'a'.repeat(64),
    '--model',
    'gpt-5.6-sol',
    '--concurrency',
    '4',
    '--output-dir',
    '/tmp/new-evidence',
  ]);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /concurrency.*1.*3/i);
});
