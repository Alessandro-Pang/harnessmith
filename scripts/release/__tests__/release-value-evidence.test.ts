import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import {
  candidateArtifact,
  digest,
  temporaryDirectory,
} from '../../../packages/evaluation/src/__tests__/run-fixture.js';
import { loadValueContract } from '../../../packages/evaluation/src/value/contract/value-contract.js';
import {
  assertPreparedValueEvidence,
  requireReleaseValueReport,
} from '../release-value-evidence.js';
import { writeValueEvidence, writeValueReport } from './release-value-fixture.js';

const candidateSha256 = digest(readFileSync(candidateArtifact));
const head = 'a'.repeat(40);

/** A hand-written summary with current digests but no raw runs directory (the old trusted shape). */
function writeSummaryOnly(directory: string, overrides: Record<string, unknown> = {}): string {
  const contract = loadValueContract();
  const report = {
    schemaVersion: 1,
    recordType: 'value-comparison-report',
    generatedAt: '2026-08-24T12:00:00.000Z',
    head,
    contract: {
      corpusId: contract.corpus.corpusId,
      corpusDigest: contract.corpusDigest,
      evaluatorContractSha256: contract.evaluatorContractSha256,
      freezeStatus: 'frozen',
      frozenAt: '2026-01-01T00:00:00.000Z',
    },
    bindings: {
      baseline: { path: '/baseline.tgz', sha256: 'b'.repeat(64) },
      candidate: { path: candidateArtifact, sha256: candidateSha256 },
      hostId: 'codex',
      hostVersion: 'codex-test 1.0.0',
      modelId: 'test-model',
    },
    contractConsistency: 'consistent',
    validationErrors: [],
    rerunAllArms: false,
    result: 'measured',
    arms: [],
    negativeTransfer: {
      baselineArm: 'current-harness',
      candidateArm: 'final-candidate',
      status: 'none',
      cells: [],
      successRateRegression: null,
    },
    inconclusive: [],
    notes: [],
    ...overrides,
  };
  const path = join(directory, 'value-report.json');
  writeFileSync(path, `${JSON.stringify(report, null, 2)}\n`);
  return path;
}

function firstTrial(directory: string): { armId: string; cellId: string; path: string } {
  const record = JSON.parse(
    readFileSync(
      join(directory, 'trials', 'final-candidate', 'vc-memory-recall-fact.json'),
      'utf8',
    ),
  );
  return {
    armId: record.armId,
    cellId: record.cellId,
    path: join(directory, 'trials', 'final-candidate', 'vc-memory-recall-fact.json'),
  };
}

test('a faithful frozen measured four-arm runs directory satisfies the strict loader', () => {
  const directory = temporaryDirectory();
  const path = writeValueReport(directory);
  assert.doesNotThrow(() => requireReleaseValueReport(path, candidateSha256, head));
});

test('rejects a hand-written current-digest summary with empty arms and no raw trials', () => {
  const directory = temporaryDirectory();
  const path = writeSummaryOnly(directory);
  assert.throws(
    () => requireReleaseValueReport(path, candidateSha256, head),
    /missing trial|four arms/i,
  );
});

test('rejects a summary whose arms omit one of the four arms even with raw trials present', () => {
  const directory = temporaryDirectory();
  const path = writeValueReport(directory, { arms: [] });
  assert.throws(() => requireReleaseValueReport(path, candidateSha256, head), /four arms/i);
});

test('rejects a forged passed outcome that raw evidence does not reproduce', () => {
  const directory = temporaryDirectory();
  const path = writeValueReport(directory);
  const trial = firstTrial(directory);
  // Strip the final-response marker from the raw evidence but keep the record claiming passed.
  const evidencePath = join(directory, 'evidence', `${trial.armId}--${trial.cellId}.json`);
  const bundle = JSON.parse(readFileSync(evidencePath, 'utf8'));
  bundle.finalResponse = '';
  writeFileSync(evidencePath, `${JSON.stringify(bundle, null, 2)}\n`);
  const record = JSON.parse(readFileSync(trial.path, 'utf8'));
  record.evidence.finalResponseSha256 = null;
  writeFileSync(trial.path, `${JSON.stringify(record, null, 2)}\n`);
  assert.throws(() => requireReleaseValueReport(path, candidateSha256, head), /not reproducible/i);
});

test('rejects a product trial with no captured transcript', () => {
  const directory = temporaryDirectory();
  const path = writeValueReport(directory);
  const trial = firstTrial(directory);
  rmSync(join(directory, 'transcripts', `${trial.armId}--${trial.cellId}--attempt-1.jsonl`));
  assert.throws(() => requireReleaseValueReport(path, candidateSha256, head), /transcript/i);
});

test('rejects a transcript whose bytes do not hash to the recorded digest', () => {
  const directory = temporaryDirectory();
  const path = writeValueReport(directory);
  const trial = firstTrial(directory);
  writeFileSync(
    join(directory, 'transcripts', `${trial.armId}--${trial.cellId}--attempt-1.jsonl`),
    'tampered transcript\n',
  );
  assert.throws(() => requireReleaseValueReport(path, candidateSha256, head), /unverifiable/i);
});

test('rejects a missing expected cell', () => {
  const directory = temporaryDirectory();
  const path = writeValueReport(directory);
  rmSync(firstTrial(directory).path);
  assert.throws(() => requireReleaseValueReport(path, candidateSha256, head), /missing trial/i);
});

test('rejects an extra cell outside the frozen contract', () => {
  const directory = temporaryDirectory();
  const path = writeValueReport(directory);
  const trial = firstTrial(directory);
  const record = JSON.parse(readFileSync(trial.path, 'utf8'));
  record.cellId = 'vc-not-in-corpus';
  writeFileSync(
    join(directory, 'trials', trial.armId, 'vc-not-in-corpus.json'),
    `${JSON.stringify(record, null, 2)}\n`,
  );
  assert.throws(() => requireReleaseValueReport(path, candidateSha256, head), /unexpected trial/i);
});

test('rejects a duplicate arm/cell trial record', () => {
  const directory = temporaryDirectory();
  const path = writeValueReport(directory);
  const trial = firstTrial(directory);
  const record = JSON.parse(readFileSync(trial.path, 'utf8'));
  writeFileSync(
    join(directory, 'trials', trial.armId, 'duplicate-copy.json'),
    `${JSON.stringify(record, null, 2)}\n`,
  );
  assert.throws(() => requireReleaseValueReport(path, candidateSha256, head), /duplicate trial/i);
});

test('resume re-verifies reportSha256 and rejects tampered report bytes', () => {
  const directory = temporaryDirectory();
  writeValueEvidence(directory, candidateSha256, head);
  assert.doesNotThrow(() => assertPreparedValueEvidence(directory, candidateSha256, head));
  const evidence = JSON.parse(readFileSync(join(directory, 'value-evidence.json'), 'utf8'));
  writeFileSync(evidence.reportPath, `${readFileSync(evidence.reportPath, 'utf8')}\n`);
  assert.throws(
    () => assertPreparedValueEvidence(directory, candidateSha256, head),
    /reportSha256 drift/i,
  );
  assert.ok(existsSync(evidence.reportPath));
});
