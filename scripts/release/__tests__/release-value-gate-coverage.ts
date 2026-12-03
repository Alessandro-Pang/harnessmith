import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadValueContract } from '../../../packages/evaluation/src/value/contract/value-contract.js';
import {
  assertPreparedValueEvidence,
  persistReleaseValueBinding,
  requireReleaseValueReport,
  valueReportFileSha256,
} from '../release-value-evidence.js';
import {
  faithfulValueReport,
  readJson,
  valueCandidatePath,
  valueCandidateSha256,
  valueHead,
  valueTempDirectory,
  writeJson,
} from './release-value-coverage-support.js';
import { writeValueEvidenceCore } from './release-value-fixture-core.js';

/** Native c8 behavior coverage for the frozen measured gate fields and the resume binding. */
export function coverValueReportGate(): void {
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
    { head: 'not-a-sha' },
    { head: 'b'.repeat(40) },
    { bindings: null },
    {
      bindings: {
        baseline: { path: '/baseline.tgz', sha256: 'b'.repeat(64) },
        candidate: { path: valueCandidatePath, sha256: 'f'.repeat(64) },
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
    const directory = valueTempDirectory();
    try {
      const path = faithfulValueReport(directory);
      const report = readJson(path);
      const mutated = join(directory, 'value-report-mutated.json');
      writeJson(mutated, { ...report, ...override });
      assert.throws(
        () => requireReleaseValueReport(mutated, valueCandidateSha256, valueHead),
        /frozen measured four-arm gate/i,
      );
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }

  // Missing, non-file and invalid-JSON reports fail closed.
  const directory = valueTempDirectory();
  try {
    assert.throws(
      () =>
        requireReleaseValueReport(join(directory, 'absent.json'), valueCandidateSha256, valueHead),
      /Release value report is missing/i,
    );
    assert.throws(
      () => requireReleaseValueReport(directory, valueCandidateSha256, valueHead),
      /Release value report is missing/i,
    );
    const invalid = join(directory, 'invalid.json');
    writeFileSync(invalid, '{not json');
    assert.throws(
      () => requireReleaseValueReport(invalid, valueCandidateSha256, valueHead),
      /Invalid release value report/i,
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }

  // HARNESS_VALUE_REPORT fallback and the no-path fail-closed error.
  const envDirectory = valueTempDirectory();
  const previous = process.env.HARNESS_VALUE_REPORT;
  try {
    const path = faithfulValueReport(envDirectory);
    process.env.HARNESS_VALUE_REPORT = path;
    assert.doesNotThrow(() =>
      requireReleaseValueReport(undefined, valueCandidateSha256, valueHead),
    );
    delete process.env.HARNESS_VALUE_REPORT;
    assert.throws(
      () => requireReleaseValueReport(undefined, valueCandidateSha256, valueHead),
      /frozen measured four-arm value report/i,
    );
  } finally {
    if (previous === undefined) delete process.env.HARNESS_VALUE_REPORT;
    else process.env.HARNESS_VALUE_REPORT = previous;
    rmSync(envDirectory, { recursive: true, force: true });
  }
}

export function coverValueResumeBinding(): void {
  const contract = loadValueContract();
  // Persist binds the exact report bytes once for state and evidence.
  const prepared = valueTempDirectory();
  try {
    const reportPath = faithfulValueReport(prepared);
    const triple = persistReleaseValueBinding(
      prepared,
      reportPath,
      valueCandidateSha256,
      valueHead,
      {
        corpusDigest: contract.corpusDigest,
        evaluatorContractSha256: contract.evaluatorContractSha256,
      },
    );
    assert.equal(triple.valueReportSha256, valueReportFileSha256(reportPath));
    assert.doesNotThrow(() =>
      assertPreparedValueEvidence(prepared, valueCandidateSha256, valueHead),
    );
    // Tampered report bytes fail closed on resume.
    writeFileSync(reportPath, `${readFileSync(reportPath, 'utf8')}\n`);
    assert.throws(
      () => assertPreparedValueEvidence(prepared, valueCandidateSha256, valueHead),
      /reportSha256 drift/i,
    );
  } finally {
    rmSync(prepared, { recursive: true, force: true });
  }

  // Absent / malformed / structurally invalid evidence fails closed.
  const empty = valueTempDirectory();
  try {
    assert.throws(
      () => assertPreparedValueEvidence(empty, valueCandidateSha256, valueHead),
      /Release value evidence is missing/i,
    );
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }
  const invalidJson = valueTempDirectory();
  try {
    writeFileSync(join(invalidJson, 'value-evidence.json'), '{not json');
    assert.throws(
      () => assertPreparedValueEvidence(invalidJson, valueCandidateSha256, valueHead),
      /Invalid release value evidence/i,
    );
  } finally {
    rmSync(invalidJson, { recursive: true, force: true });
  }
  const validEvidence = {
    schemaVersion: 2,
    reportPath: '/kyrbis-value-evidence-probe/value-report.json',
    candidateSha256: valueCandidateSha256,
    head: valueHead,
    corpusDigest: contract.corpusDigest,
    evaluatorContractSha256: contract.evaluatorContractSha256,
    reportSha256: 'c'.repeat(64),
  };
  for (const evidence of [
    [validEvidence],
    { ...validEvidence, schemaVersion: 1 },
    { ...validEvidence, candidateSha256: 'invalid' },
    { ...validEvidence, head: 'xyz' },
    { ...validEvidence, corpusDigest: 'invalid' },
    { ...validEvidence, evaluatorContractSha256: 'invalid' },
    { ...validEvidence, reportSha256: 'invalid' },
  ]) {
    const directory = valueTempDirectory();
    try {
      writeJson(join(directory, 'value-evidence.json'), evidence);
      assert.throws(
        () => assertPreparedValueEvidence(directory, valueCandidateSha256, valueHead),
        /Invalid release value evidence structure/i,
      );
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }

  // Candidate/HEAD mismatch, contract drift and a vanished report fail closed.
  const bound = valueTempDirectory();
  try {
    writeValueEvidenceCore(bound, valueCandidateSha256, valueHead, valueCandidatePath);
    assert.throws(
      () => assertPreparedValueEvidence(bound, 'd'.repeat(64), valueHead),
      /does not match the candidate\/HEAD/i,
    );
    assert.throws(
      () => assertPreparedValueEvidence(bound, valueCandidateSha256, 'b'.repeat(40)),
      /does not match the candidate\/HEAD/i,
    );
    const evidenceFile = join(bound, 'value-evidence.json');
    const drifted = readJson(evidenceFile);
    drifted.corpusDigest = 'e'.repeat(64);
    writeJson(evidenceFile, drifted);
    assert.throws(
      () => assertPreparedValueEvidence(bound, valueCandidateSha256, valueHead),
      /contract drifted/i,
    );
  } finally {
    rmSync(bound, { recursive: true, force: true });
  }
  const vanished = valueTempDirectory();
  try {
    writeValueEvidenceCore(vanished, valueCandidateSha256, valueHead, valueCandidatePath);
    const evidence = readJson(join(vanished, 'value-evidence.json'));
    rmSync(String(evidence.reportPath));
    assert.throws(
      () => assertPreparedValueEvidence(vanished, valueCandidateSha256, valueHead),
      /Release value report is missing/i,
    );
  } finally {
    rmSync(vanished, { recursive: true, force: true });
  }

  // valueReportFileSha256 hashes the exact file bytes.
  const bytes = valueTempDirectory();
  try {
    const path = join(bytes, 'bytes.json');
    writeFileSync(path, '{"exact":true}\n');
    assert.equal(
      valueReportFileSha256(path),
      createHash('sha256').update('{"exact":true}\n').digest('hex'),
    );
  } finally {
    rmSync(bytes, { recursive: true, force: true });
  }
}
