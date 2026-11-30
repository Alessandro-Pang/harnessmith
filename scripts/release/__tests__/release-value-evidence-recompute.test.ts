import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import {
  candidateArtifact,
  digest,
  temporaryDirectory,
} from '../../../packages/evaluation/src/__tests__/run-fixture.js';
import {
  loadValueContract,
  sha256Hex,
} from '../../../packages/evaluation/src/value/contract/value-contract.js';
import {
  assertPreparedValueEvidence,
  persistReleaseValueBinding,
  requireReleaseValueReport,
  valueReportFileSha256,
  writeReleaseValueEvidence,
} from '../release-value-evidence.js';
import { writeValueEvidence, writeValueReport } from './release-value-fixture.js';

const candidateSha256 = digest(readFileSync(candidateArtifact));
const head = 'a'.repeat(40);

function readJson(path: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
}

function writeJson(path: string, value: unknown): void {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

function trialPath(directory: string, armId: string, cellId: string): string {
  return join(directory, 'trials', armId, `${cellId}.json`);
}

function bundlePath(directory: string, armId: string, cellId: string): string {
  return join(directory, 'evidence', `${armId}--${cellId}.json`);
}

test('rejects a final response whose bytes drifted from the recorded digest', () => {
  const directory = temporaryDirectory();
  const path = writeValueReport(directory);
  const bundleFile = bundlePath(directory, 'final-candidate', 'vc-memory-recall-fact');
  const bundle = readJson(bundleFile);
  bundle.finalResponse = `${String(bundle.finalResponse)} drifted`;
  writeJson(bundleFile, bundle);
  assert.throws(
    () => requireReleaseValueReport(path, candidateSha256, head),
    /final response hash is unverifiable/i,
  );
});

test('rejects a null final-response digest while raw evidence still carries a response', () => {
  const directory = temporaryDirectory();
  const path = writeValueReport(directory);
  const recordFile = trialPath(directory, 'final-candidate', 'vc-memory-recall-fact');
  const record = readJson(recordFile);
  (record.evidence as Record<string, unknown>).finalResponseSha256 = null;
  writeJson(recordFile, record);
  assert.throws(
    () => requireReleaseValueReport(path, candidateSha256, head),
    /final response evidence drifted/i,
  );
});

test('rejects a product trial whose raw check evidence bundle is absent', () => {
  const directory = temporaryDirectory();
  const path = writeValueReport(directory);
  rmSync(bundlePath(directory, 'final-candidate', 'vc-memory-recall-fact'));
  assert.throws(
    () => requireReleaseValueReport(path, candidateSha256, head),
    /no raw check evidence/i,
  );
});

test('rejects malformed or misbound check evidence bundles fail-closed', () => {
  const variants: Array<(bundle: Record<string, unknown>) => void> = [
    () => {
      // invalid JSON handled separately below
    },
    (bundle) => {
      bundle.recordType = 'something-else';
    },
    (bundle) => {
      bundle.schemaVersion = 2;
    },
    (bundle) => {
      bundle.armId = 'current-harness';
    },
    (bundle) => {
      bundle.cellId = 'vc-memory-recall-selective';
    },
  ];
  for (const mutate of variants.slice(1)) {
    const directory = temporaryDirectory();
    const path = writeValueReport(directory);
    const bundleFile = bundlePath(directory, 'final-candidate', 'vc-memory-recall-fact');
    const bundle = readJson(bundleFile);
    mutate(bundle);
    writeJson(bundleFile, bundle);
    assert.throws(
      () => requireReleaseValueReport(path, candidateSha256, head),
      /no raw check evidence/i,
    );
  }
  const directory = temporaryDirectory();
  const path = writeValueReport(directory);
  writeFileSync(bundlePath(directory, 'final-candidate', 'vc-memory-recall-fact'), 'not json');
  assert.throws(
    () => requireReleaseValueReport(path, candidateSha256, head),
    /no raw check evidence/i,
  );
});

test('rejects a trial that is not a measured product outcome', () => {
  const directory = temporaryDirectory();
  const path = writeValueReport(directory);
  const recordFile = trialPath(directory, 'final-candidate', 'vc-memory-recall-fact');
  const record = readJson(recordFile);
  record.outcome = 'not-measured';
  record.reasonCode = 'transport-unavailable';
  record.termination = 'transport-failure';
  record.attempts = 0;
  record.checks = [];
  record.evidence = { finalResponseSha256: null, transcriptSha256: null };
  writeJson(recordFile, record);
  assert.throws(
    () => requireReleaseValueReport(path, candidateSha256, head),
    /not a measured product outcome/i,
  );
});

test('rejects a trial whose contract digests drifted from the current corpus', () => {
  const directory = temporaryDirectory();
  const path = writeValueReport(directory);
  const recordFile = trialPath(directory, 'final-candidate', 'vc-memory-recall-fact');
  const record = readJson(recordFile);
  record.corpusDigest = 'f'.repeat(64);
  writeJson(recordFile, record);
  assert.throws(
    () => requireReleaseValueReport(path, candidateSha256, head),
    /failed contract validation/i,
  );
});

test('rejects claimed per-check results that raw evidence does not reproduce', () => {
  const directory = temporaryDirectory();
  const path = writeValueReport(directory);
  const cellId = 'vc-memory-recall-selective';
  // Raw evidence now contains both the relevant marker and the distractor: check-1 passes,
  // check-2 (absent) fails. The record claims the opposite per-check verdicts while keeping
  // the same overall behavior-failed outcome, so only a per-check recompute can catch it.
  const bundleFile = bundlePath(directory, 'final-candidate', cellId);
  const bundle = readJson(bundleFile);
  const drifted = 'KYRBIS-VC-SELECT-52 KYRBIS-VC-NOISE-19';
  bundle.finalResponse = drifted;
  writeJson(bundleFile, bundle);
  const recordFile = trialPath(directory, 'final-candidate', cellId);
  const record = readJson(recordFile);
  record.outcome = 'behavior-failed';
  (record.evidence as Record<string, unknown>).finalResponseSha256 = sha256Hex(drifted);
  record.checks = [
    { id: 'check-1', kind: 'exact-marker-match', passed: false },
    { id: 'check-2', kind: 'exact-marker-match', passed: true },
  ];
  writeJson(recordFile, record);
  assert.throws(
    () => requireReleaseValueReport(path, candidateSha256, head),
    /checks are not reproducible/i,
  );
});

test('rejects raw evidence that recomputes a detected negative transfer', () => {
  const directory = temporaryDirectory();
  const path = writeValueReport(directory);
  const cellId = 'vc-memory-recall-fact';
  // The candidate arm loses the seeded marker while the current-harness arm keeps passing:
  // the summary still claims no negative transfer, but the raw recompute detects one.
  const bundleFile = bundlePath(directory, 'final-candidate', cellId);
  const bundle = readJson(bundleFile);
  bundle.finalResponse = '';
  writeJson(bundleFile, bundle);
  const recordFile = trialPath(directory, 'final-candidate', cellId);
  const record = readJson(recordFile);
  record.outcome = 'behavior-failed';
  (record.evidence as Record<string, unknown>).finalResponseSha256 = null;
  record.checks = [
    { id: 'check-1', kind: 'exact-marker-match', passed: false },
    { id: 'check-2', kind: 'state-digest', passed: true },
  ];
  writeJson(recordFile, record);
  assert.throws(() => requireReleaseValueReport(path, candidateSha256, head), /negative transfer/i);
});

test('every frozen measured gate field is enforced against the exact candidate/HEAD', () => {
  const contract = loadValueContract();
  const overrides: Array<Record<string, unknown>> = [
    { schemaVersion: 2 },
    { recordType: 'other-record' },
    { result: 'inconclusive' },
    { rerunAllArms: true },
    { validationErrors: ['drift'] },
    { contract: null },
    {
      contract: {
        corpusId: contract.corpus.corpusId,
        corpusDigest: contract.corpusDigest,
        evaluatorContractSha256: contract.evaluatorContractSha256,
        freezeStatus: 'proposed',
        frozenAt: null,
      },
    },
    {
      contract: {
        corpusId: contract.corpus.corpusId,
        corpusDigest: 'f'.repeat(64),
        evaluatorContractSha256: contract.evaluatorContractSha256,
        freezeStatus: 'frozen',
        frozenAt: '2026-01-01T00:00:00.000Z',
      },
    },
    {
      contract: {
        corpusId: contract.corpus.corpusId,
        corpusDigest: contract.corpusDigest,
        evaluatorContractSha256: 'f'.repeat(64),
        freezeStatus: 'frozen',
        frozenAt: '2026-01-01T00:00:00.000Z',
      },
    },
    { head: 'not-a-sha' },
    { head: 'b'.repeat(40) },
    { bindings: null },
    {
      bindings: {
        baseline: { path: '/baseline.tgz', sha256: 'b'.repeat(64) },
        candidate: { path: candidateArtifact, sha256: 'f'.repeat(64) },
      },
    },
    {
      negativeTransfer: {
        baselineArm: 'current-harness',
        candidateArm: 'final-candidate',
        status: 'detected',
        cells: [],
        successRateRegression: null,
      },
    },
  ];
  for (const override of overrides) {
    const directory = temporaryDirectory();
    const path = writeValueReport(directory);
    const report = readJson(path);
    writeJson(join(directory, 'value-report-mutated.json'), { ...report, ...override });
    assert.throws(
      () =>
        requireReleaseValueReport(
          join(directory, 'value-report-mutated.json'),
          candidateSha256,
          head,
        ),
      /frozen measured four-arm gate/i,
      JSON.stringify(override),
    );
  }
});

test('requireReleaseValueReport uses HARNESS_VALUE_REPORT and fails closed without any path', () => {
  const directory = temporaryDirectory();
  const path = writeValueReport(directory);
  const previous = process.env.HARNESS_VALUE_REPORT;
  try {
    process.env.HARNESS_VALUE_REPORT = path;
    assert.doesNotThrow(() => requireReleaseValueReport(undefined, candidateSha256, head));
    delete process.env.HARNESS_VALUE_REPORT;
    assert.throws(
      () => requireReleaseValueReport(undefined, candidateSha256, head),
      /frozen measured four-arm value report/i,
    );
  } finally {
    if (previous === undefined) delete process.env.HARNESS_VALUE_REPORT;
    else process.env.HARNESS_VALUE_REPORT = previous;
  }
});

test('missing, non-file and invalid-JSON reports fail closed', () => {
  const directory = temporaryDirectory();
  assert.throws(
    () => requireReleaseValueReport(join(directory, 'absent.json'), candidateSha256, head),
    /Release value report is missing/i,
  );
  assert.throws(
    () => requireReleaseValueReport(directory, candidateSha256, head),
    /Release value report is missing/i,
  );
  const invalid = join(directory, 'invalid.json');
  writeFileSync(invalid, '{not json');
  assert.throws(
    () => requireReleaseValueReport(invalid, candidateSha256, head),
    /Invalid release value report/i,
  );
});

test('persistReleaseValueBinding hashes the exact report bytes once for state and evidence', () => {
  const directory = temporaryDirectory();
  const contract = loadValueContract();
  const reportPath = writeValueReport(directory);
  const triple = persistReleaseValueBinding(directory, reportPath, candidateSha256, head, {
    corpusDigest: contract.corpusDigest,
    evaluatorContractSha256: contract.evaluatorContractSha256,
  });
  assert.equal(triple.corpusDigest, contract.corpusDigest);
  assert.equal(triple.evaluatorContractSha256, contract.evaluatorContractSha256);
  assert.equal(triple.valueReportSha256, valueReportFileSha256(reportPath));
  const evidence = readJson(join(directory, 'value-evidence.json'));
  assert.equal(evidence.schemaVersion, 2);
  assert.equal(evidence.reportSha256, triple.valueReportSha256);
  assert.doesNotThrow(() => assertPreparedValueEvidence(directory, candidateSha256, head));
});

test('valueReportFileSha256 hashes the exact file bytes', () => {
  const directory = temporaryDirectory();
  const path = join(directory, 'bytes.json');
  writeFileSync(path, '{"exact":true}\n');
  assert.equal(
    valueReportFileSha256(path),
    createHash('sha256').update('{"exact":true}\n').digest('hex'),
  );
});

test('resume fails closed on absent, malformed or structurally invalid value evidence', () => {
  const empty = temporaryDirectory();
  assert.throws(
    () => assertPreparedValueEvidence(empty, candidateSha256, head),
    /Release value evidence is missing/i,
  );
  const directoryEvidence = temporaryDirectory();
  mkdirSync(join(directoryEvidence, 'value-evidence.json'));
  assert.throws(
    () => assertPreparedValueEvidence(directoryEvidence, candidateSha256, head),
    /Release value evidence is missing/i,
  );
  const invalidJson = temporaryDirectory();
  writeFileSync(join(invalidJson, 'value-evidence.json'), '{not json');
  assert.throws(
    () => assertPreparedValueEvidence(invalidJson, candidateSha256, head),
    /Invalid release value evidence/i,
  );
  const contract = loadValueContract();
  const validEvidence = {
    schemaVersion: 2,
    reportPath: join(temporaryDirectory(), 'value-report.json'),
    candidateSha256,
    head,
    corpusDigest: contract.corpusDigest,
    evaluatorContractSha256: contract.evaluatorContractSha256,
    reportSha256: 'c'.repeat(64),
  };
  const invalidStructures: Array<Record<string, unknown>> = [
    { ...validEvidence, schemaVersion: 1 },
    { ...validEvidence, reportPath: 42 },
    { ...validEvidence, candidateSha256: 'invalid' },
    { ...validEvidence, head: 'xyz' },
    { ...validEvidence, corpusDigest: 'invalid' },
    { ...validEvidence, evaluatorContractSha256: 'invalid' },
    { ...validEvidence, reportSha256: 'invalid' },
  ];
  for (const evidence of invalidStructures) {
    const directory = temporaryDirectory();
    writeJson(join(directory, 'value-evidence.json'), evidence);
    assert.throws(
      () => assertPreparedValueEvidence(directory, candidateSha256, head),
      /Invalid release value evidence structure/i,
    );
  }
  const arrayEvidence = temporaryDirectory();
  writeJson(join(arrayEvidence, 'value-evidence.json'), [validEvidence]);
  assert.throws(
    () => assertPreparedValueEvidence(arrayEvidence, candidateSha256, head),
    /Invalid release value evidence structure/i,
  );
});

test('resume rejects candidate/HEAD mismatch, contract drift and a vanished report', () => {
  const directory = temporaryDirectory();
  writeValueEvidence(directory, candidateSha256, head);
  assert.throws(
    () => assertPreparedValueEvidence(directory, 'd'.repeat(64), head),
    /does not match the candidate\/HEAD/i,
  );
  assert.throws(
    () => assertPreparedValueEvidence(directory, candidateSha256, 'b'.repeat(40)),
    /does not match the candidate\/HEAD/i,
  );
  const evidenceFile = join(directory, 'value-evidence.json');
  const driftedContract = readJson(evidenceFile);
  driftedContract.corpusDigest = 'e'.repeat(64);
  writeJson(evidenceFile, driftedContract);
  assert.throws(
    () => assertPreparedValueEvidence(directory, candidateSha256, head),
    /contract drifted/i,
  );
  const driftedEvaluator = readJson(evidenceFile);
  driftedEvaluator.corpusDigest = loadValueContract().corpusDigest;
  driftedEvaluator.evaluatorContractSha256 = 'e'.repeat(64);
  writeJson(evidenceFile, driftedEvaluator);
  assert.throws(
    () => assertPreparedValueEvidence(directory, candidateSha256, head),
    /contract drifted/i,
  );
  const missingReport = temporaryDirectory();
  writeValueEvidence(missingReport, candidateSha256, head);
  const evidence = readJson(join(missingReport, 'value-evidence.json'));
  rmSync(String(evidence.reportPath));
  assert.throws(
    () => assertPreparedValueEvidence(missingReport, candidateSha256, head),
    /Release value report is missing/i,
  );
});

test('writeReleaseValueEvidence persists a schema-2 binding readable by resume', () => {
  const directory = temporaryDirectory();
  const contract = loadValueContract();
  const reportPath = writeValueReport(directory);
  writeReleaseValueEvidence(directory, {
    schemaVersion: 2,
    reportPath,
    candidateSha256,
    head,
    corpusDigest: contract.corpusDigest,
    evaluatorContractSha256: contract.evaluatorContractSha256,
    reportSha256: valueReportFileSha256(reportPath),
  });
  assert.doesNotThrow(() => assertPreparedValueEvidence(directory, candidateSha256, head));
});
