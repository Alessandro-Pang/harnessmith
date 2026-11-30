import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { test } from 'vitest';
import { run, temporaryDirectory, writeRun } from '../../__tests__/run-fixture.js';

function driftedRun(): string {
  const runsDirectory = temporaryDirectory();
  const path = writeRun(runsDirectory);
  const record = JSON.parse(readFileSync(path, 'utf8'));
  record.subject.dependencySha256 = 'f'.repeat(64);
  writeFileSync(path, `${JSON.stringify(record, null, 2)}\n`);
  return runsDirectory;
}

test('release gate fails closed without a suite summary even when behavior records drift', () => {
  const result = run(['gate', '--runs-dir', driftedRun(), '--max-age-days', '30', '--json']);

  assert.equal(result.status, 1);
  assert.equal(result.stdout.trim(), '');
  assert.match(result.stderr, /complete unified evaluation suite record is required/);
  assert.match(result.stderr, /pnpm run eval:codex/);
  assert.doesNotMatch(result.stderr, /subject-drift/);
  assert.doesNotMatch(result.stderr, /EVAL_COVERAGE_INCOMPLETE/);
});

test('release gate text output points to the current eval:codex suite command', () => {
  const runsDirectory = temporaryDirectory();
  writeRun(runsDirectory);

  const result = run(['gate', '--runs-dir', runsDirectory]);

  assert.equal(result.status, 1);
  assert.match(result.stderr, /complete unified evaluation suite record is required/);
  assert.match(result.stderr, /standalone behavior records cannot satisfy the release gate/);
  assert.match(result.stderr, /pnpm run eval:codex/);
});
