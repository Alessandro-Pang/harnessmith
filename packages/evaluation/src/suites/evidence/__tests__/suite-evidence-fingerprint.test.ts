import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import {
  currentFingerprint,
  temporaryDirectory,
  writeRun,
} from '../../../__tests__/run-fixture.js';
import type { EvaluationCase } from '../../registry/eval-suite-registry.js';
import { bindCaseEvidence } from '../eval-suite-evidence.js';

const entry: EvaluationCase = {
  id: 'behavior:bootstrap-global-memory',
  family: 'behavior',
  sourceId: 'bootstrap-global-memory',
  implemented: true,
  requirements: ['behavior:bootstrap-global-memory'],
};

test('suite evidence binding rejects a stale Behavior scenario fingerprint and assertions', () => {
  const fingerprint = currentFingerprint();
  const root = temporaryDirectory();
  const directory = join(root, 'behavior', 'behavior--bootstrap-global-memory', 'attempt-1');
  const path = writeRun(directory, {
    scenarioId: 'bootstrap-global-memory',
    runId: 'codex-bootstrap-stale-fixture',
  });
  const record = JSON.parse(readFileSync(path, 'utf8'));
  record.subject.scenarioSha256 = 'f'.repeat(64);
  record.scenarioAssertions[0].description = 'tampered assertion';
  writeFileSync(path, JSON.stringify(record));
  const bound = bindCaseEvidence(
    root,
    entry,
    {
      scenarioId: entry.id,
      outcome: 'passed',
      termination: 'completed',
      attempts: 1,
      transportFailures: 0,
    },
    fingerprint.packageArtifactSha256,
    'test-model',
    'codex',
  );
  assert.equal(bound.outcome, 'evaluator-failed');
  assert.match(bound.evidenceError ?? '', /current full-case fingerprint/u);
});
