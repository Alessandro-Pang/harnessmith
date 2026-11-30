import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { test } from 'vitest';
import {
  currentFingerprint,
  run,
  temporaryDirectory,
  writeRun,
} from '../../__tests__/run-fixture.js';

test('validator retains historical scenario records without applying current assertion text', () => {
  const runsDirectory = temporaryDirectory();
  const path = writeRun(runsDirectory);
  const record = JSON.parse(readFileSync(path, 'utf8'));
  record.subject.scenarioSha256 = 'f'.repeat(64);
  record.scenarioAssertions[0].description = 'Historical scenario condition.';
  writeFileSync(path, `${JSON.stringify(record, null, 2)}\n`);

  const result = run(['validate', '--runs-dir', runsDirectory]);

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Validated 1 maintainer-attested host evaluation record structure/);
});

test('release gate refuses to inherit a behavior-only matrix without unified suite evidence', () => {
  const runsDirectory = temporaryDirectory();
  const scenarioIds = Object.keys(currentFingerprint().scenarios);
  for (const scenarioId of scenarioIds) {
    const path = writeRun(runsDirectory, { scenarioId });
    const record = JSON.parse(readFileSync(path, 'utf8'));
    record.subject.packageVersion = '0.5.0';
    record.subject.packageArtifactSha256 = 'f'.repeat(64);
    // A historical artifact may be inherited only when its behavior fingerprint
    // (rulesSha256) is identical to the current candidate.
    record.subject.rulesSha256 = currentFingerprint().rulesSha256;
    writeFileSync(path, `${JSON.stringify(record, null, 2)}\n`);
  }

  const result = run(['gate', '--runs-dir', runsDirectory, '--json']);

  assert.equal(result.status, 1);
  assert.match(result.stderr, /complete unified evaluation suite record is required/);
  assert.match(result.stderr, /pnpm run eval:codex/);
  assert.equal(result.stdout.trim(), '');
});
