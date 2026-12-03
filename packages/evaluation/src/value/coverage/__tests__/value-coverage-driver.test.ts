import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { test } from 'vitest';
import { repositoryRoot } from '../../../records/eval-fingerprint.js';

const drivers = [
  ['value-coverage-driver.ts', 'value-coverage-driver: ok'],
  ['value-coverage-executor.ts', 'value-coverage-executor: ok'],
  ['value-coverage-run.ts', 'value-coverage-run: ok'],
  ['value-coverage-run-report.ts', 'value-coverage-run-report: ok'],
] as const;

test('value coverage drivers exercise the contract, executor, and run layers in-process', () => {
  for (const [file, marker] of drivers) {
    const result = spawnSync(
      process.execPath,
      [
        '--import',
        'tsx',
        join(repositoryRoot, 'packages', 'evaluation', 'src', 'value', 'coverage', file),
      ],
      { cwd: repositoryRoot, encoding: 'utf8', timeout: 120_000 },
    );
    assert.equal(result.status, 0, `${file}: ${result.stderr}`);
    assert.match(result.stdout, new RegExp(marker, 'u'));
  }
});
