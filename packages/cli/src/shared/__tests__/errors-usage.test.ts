import assert from 'node:assert/strict';
import { test } from 'vitest';
import { machineErrorReport } from '../errors.js';

test('a Runtime CliUsageError keeps CLI_USAGE classification and its message across the bundle boundary', () => {
  // Duck-typed shape emitted by the Runtime bundle (it cannot import KyrbisError).
  const usage = Object.assign(
    new Error("Scope 'project' is not a usable literal. Use krx memory status --project <path>."),
    {
      name: 'CliUsageError',
      code: 'CLI_USAGE',
      exitCode: 2,
    },
  );
  const report = machineErrorReport(usage);
  assert.equal(report.ok, false);
  assert.equal(report.error.code, 'CLI_USAGE');
  assert.equal(report.error.exitCode, 2);
  assert.match(report.error.message, /krx memory status --project <path>/);
});

test('an unrelated error is not misclassified as a usage error', () => {
  const report = machineErrorReport(new Error('boom'));
  assert.equal(report.error.code, 'INTERNAL_ERROR');
  assert.equal(report.error.exitCode, 1);
});
