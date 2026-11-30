import assert from 'node:assert/strict';
import { test } from 'vitest';
import { currentFingerprint, run } from '../../__tests__/run-fixture.js';

test('planner selects only scenarios mapped to a changed behavior source', () => {
  const result = run([
    'plan',
    '--changed-file',
    'packages/krx/src/commands/search/search.ts',
    '--json',
  ]);

  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), {
    version: 1,
    tier: 'L2',
    reason: 'mapped-behavior-change',
    changedFiles: ['packages/krx/src/commands/search/search.ts'],
    scenarios: ['progressive-disclosure'],
  });
});

test('planner fails closed to the complete L3 matrix for an unmapped behavior source', () => {
  const result = run(['plan', '--changed-file', 'packages/krx/src/lib/new-behavior.ts', '--json']);

  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.equal(output.tier, 'L3');
  assert.equal(output.reason, 'unmapped-behavior-source');
  assert.deepEqual(output.scenarios, Object.keys(currentFingerprint().scenarios));
});

test('planner treats backend tool catalog changes as behavior changes', () => {
  const result = run([
    'plan',
    '--changed-file',
    'template/skills/krx-harness/assets/data/tool-catalog.yaml',
    '--json',
  ]);

  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout) as { tier: string };
  assert.notEqual(output.tier, 'L1');
});

test('planner never treats the installed skill entry as deterministic-only', () => {
  const result = run(['plan', '--changed-file', 'template/skills/krx-harness/SKILL.md', '--json']);
  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout) as { tier: string; reason: string };
  assert.equal(output.tier, 'L3');
  assert.equal(output.reason, 'unmapped-behavior-source');
});

test('planner treats shared runtime primitives as behavior changes', () => {
  const result = run([
    'plan',
    '--changed-file',
    'packages/shared/src/filesystem/atomic-write.ts',
    '--json',
  ]);

  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.equal(output.tier, 'L3');
  assert.equal(output.reason, 'unmapped-behavior-source');
  assert.deepEqual(output.scenarios, Object.keys(currentFingerprint().scenarios));
});

test('planner keeps non-behavior changes in deterministic L1', () => {
  const result = run(['plan', '--changed-file', 'README.md', '--json']);

  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), {
    version: 1,
    tier: 'L1',
    reason: 'deterministic-only',
    changedFiles: ['README.md'],
    scenarios: [],
  });
});

test('planner fails closed to L3 when mapped changes exceed the L2 scenario bound', () => {
  const result = run([
    'plan',
    '--changed-file',
    'packages/cli/src/installation/install/install.ts',
    'packages/cli/src/cli.ts',
    '--json',
  ]);

  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.equal(output.tier, 'L3');
  assert.equal(output.reason, 'selection-exceeds-l2-limit');
  assert.deepEqual(output.scenarios, Object.keys(currentFingerprint().scenarios));
});

test('planner rejects unsafe changed-file paths', () => {
  for (const path of [
    '../packages/cli/src/installation/install/install.ts',
    'C:/packages/cli/src/installation/install/install.ts',
  ]) {
    const result = run(['plan', '--changed-file', path, '--json']);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Unsafe changed file path/);
  }
});
