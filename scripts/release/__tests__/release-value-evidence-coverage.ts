import assert from 'node:assert/strict';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sha256Hex } from '../../../packages/evaluation/src/value/contract/value-contract.js';
import { requireReleaseValueReport } from '../release-value-evidence.js';
import {
  bundlePath,
  faithfulValueReport,
  readJson,
  trialPath,
  valueCandidateSha256,
  valueHead,
  valueTempDirectory,
  writeJson,
} from './release-value-coverage-support.js';

/**
 * Native c8 behavior coverage for the strict raw-evidence loader. Vitest workers can drop V8
 * coverage for these modules, so deterministic evidence comes from this plain-node driver
 * exercising the same public fail-closed branches as the vitest suite.
 */
export function coverValueReportLoader(): void {
  // A faithful frozen measured four-arm runs directory satisfies the strict loader.
  const faithful = valueTempDirectory();
  try {
    const path = faithfulValueReport(faithful);
    assert.doesNotThrow(() => requireReleaseValueReport(path, valueCandidateSha256, valueHead));
  } finally {
    rmSync(faithful, { recursive: true, force: true });
  }

  // Missing / extra / duplicate cells and empty arms fail closed.
  const missing = valueTempDirectory();
  try {
    const path = faithfulValueReport(missing);
    rmSync(trialPath(missing, 'final-candidate', 'vc-memory-recall-fact'));
    assert.throws(
      () => requireReleaseValueReport(path, valueCandidateSha256, valueHead),
      /missing trial/i,
    );
  } finally {
    rmSync(missing, { recursive: true, force: true });
  }
  const extra = valueTempDirectory();
  try {
    const path = faithfulValueReport(extra);
    const recordFile = trialPath(extra, 'final-candidate', 'vc-memory-recall-fact');
    const record = readJson(recordFile);
    record.cellId = 'vc-not-in-corpus';
    writeJson(join(extra, 'trials', 'final-candidate', 'vc-not-in-corpus.json'), record);
    assert.throws(
      () => requireReleaseValueReport(path, valueCandidateSha256, valueHead),
      /unexpected trial/i,
    );
  } finally {
    rmSync(extra, { recursive: true, force: true });
  }
  const duplicate = valueTempDirectory();
  try {
    const path = faithfulValueReport(duplicate);
    const record = readJson(trialPath(duplicate, 'final-candidate', 'vc-memory-recall-fact'));
    writeJson(join(duplicate, 'trials', 'final-candidate', 'duplicate-copy.json'), record);
    assert.throws(
      () => requireReleaseValueReport(path, valueCandidateSha256, valueHead),
      /duplicate trial/i,
    );
  } finally {
    rmSync(duplicate, { recursive: true, force: true });
  }
  const emptyArms = valueTempDirectory();
  try {
    const path = faithfulValueReport(emptyArms, { arms: [] });
    assert.throws(
      () => requireReleaseValueReport(path, valueCandidateSha256, valueHead),
      /four arms/i,
    );
  } finally {
    rmSync(emptyArms, { recursive: true, force: true });
  }

  // Transcript evidence must exist and hash to the recorded digest.
  const noTranscript = valueTempDirectory();
  try {
    const path = faithfulValueReport(noTranscript);
    rmSync(
      join(noTranscript, 'transcripts', 'final-candidate--vc-memory-recall-fact--attempt-1.jsonl'),
    );
    assert.throws(
      () => requireReleaseValueReport(path, valueCandidateSha256, valueHead),
      /transcript/i,
    );
  } finally {
    rmSync(noTranscript, { recursive: true, force: true });
  }
  const tamperedTranscript = valueTempDirectory();
  try {
    const path = faithfulValueReport(tamperedTranscript);
    writeFileSync(
      join(
        tamperedTranscript,
        'transcripts',
        'final-candidate--vc-memory-recall-fact--attempt-1.jsonl',
      ),
      'tampered transcript\n',
    );
    assert.throws(
      () => requireReleaseValueReport(path, valueCandidateSha256, valueHead),
      /unverifiable/i,
    );
  } finally {
    rmSync(tamperedTranscript, { recursive: true, force: true });
  }

  // Final-response evidence must hash to the recorded digest; a null digest forbids any response.
  const driftedResponse = valueTempDirectory();
  try {
    const path = faithfulValueReport(driftedResponse);
    const bundleFile = bundlePath(driftedResponse, 'final-candidate', 'vc-memory-recall-fact');
    const bundle = readJson(bundleFile);
    bundle.finalResponse = `${String(bundle.finalResponse)} drifted`;
    writeJson(bundleFile, bundle);
    assert.throws(
      () => requireReleaseValueReport(path, valueCandidateSha256, valueHead),
      /final response hash is unverifiable/i,
    );
  } finally {
    rmSync(driftedResponse, { recursive: true, force: true });
  }
  const nullDigest = valueTempDirectory();
  try {
    const path = faithfulValueReport(nullDigest);
    const recordFile = trialPath(nullDigest, 'final-candidate', 'vc-memory-recall-fact');
    const record = readJson(recordFile);
    (record.evidence as Record<string, unknown>).finalResponseSha256 = null;
    writeJson(recordFile, record);
    assert.throws(
      () => requireReleaseValueReport(path, valueCandidateSha256, valueHead),
      /final response evidence drifted/i,
    );
  } finally {
    rmSync(nullDigest, { recursive: true, force: true });
  }

  // Absent or malformed raw check evidence fails closed.
  const noBundle = valueTempDirectory();
  try {
    const path = faithfulValueReport(noBundle);
    rmSync(bundlePath(noBundle, 'final-candidate', 'vc-memory-recall-fact'));
    assert.throws(
      () => requireReleaseValueReport(path, valueCandidateSha256, valueHead),
      /no raw check evidence/i,
    );
  } finally {
    rmSync(noBundle, { recursive: true, force: true });
  }
  for (const mutate of [
    (bundle: Record<string, unknown>) => {
      bundle.recordType = 'something-else';
    },
    (bundle: Record<string, unknown>) => {
      bundle.armId = 'current-harness';
    },
  ]) {
    const directory = valueTempDirectory();
    try {
      const path = faithfulValueReport(directory);
      const bundleFile = bundlePath(directory, 'final-candidate', 'vc-memory-recall-fact');
      const bundle = readJson(bundleFile);
      mutate(bundle);
      writeJson(bundleFile, bundle);
      assert.throws(
        () => requireReleaseValueReport(path, valueCandidateSha256, valueHead),
        /no raw check evidence/i,
      );
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }
  const invalidBundle = valueTempDirectory();
  try {
    const path = faithfulValueReport(invalidBundle);
    writeFileSync(
      bundlePath(invalidBundle, 'final-candidate', 'vc-memory-recall-fact'),
      'not json',
    );
    assert.throws(
      () => requireReleaseValueReport(path, valueCandidateSha256, valueHead),
      /no raw check evidence/i,
    );
  } finally {
    rmSync(invalidBundle, { recursive: true, force: true });
  }

  // Non-product outcomes and drifted contract digests fail closed.
  const nonProduct = valueTempDirectory();
  try {
    const path = faithfulValueReport(nonProduct);
    const recordFile = trialPath(nonProduct, 'final-candidate', 'vc-memory-recall-fact');
    const record = readJson(recordFile);
    record.outcome = 'not-measured';
    record.reasonCode = 'transport-unavailable';
    record.termination = 'transport-failure';
    record.attempts = 0;
    record.checks = [];
    record.evidence = { finalResponseSha256: null, transcriptSha256: null };
    writeJson(recordFile, record);
    assert.throws(
      () => requireReleaseValueReport(path, valueCandidateSha256, valueHead),
      /not a measured product outcome/i,
    );
  } finally {
    rmSync(nonProduct, { recursive: true, force: true });
  }
  const driftedDigest = valueTempDirectory();
  try {
    const path = faithfulValueReport(driftedDigest);
    const recordFile = trialPath(driftedDigest, 'final-candidate', 'vc-memory-recall-fact');
    const record = readJson(recordFile);
    record.corpusDigest = 'f'.repeat(64);
    writeJson(recordFile, record);
    assert.throws(
      () => requireReleaseValueReport(path, valueCandidateSha256, valueHead),
      /failed contract validation/i,
    );
  } finally {
    rmSync(driftedDigest, { recursive: true, force: true });
  }

  // Per-check claims must reproduce from raw evidence even when the overall outcome matches.
  const swappedChecks = valueTempDirectory();
  try {
    const path = faithfulValueReport(swappedChecks);
    const cellId = 'vc-memory-recall-selective';
    const bundleFile = bundlePath(swappedChecks, 'final-candidate', cellId);
    const bundle = readJson(bundleFile);
    const drifted = 'KYRBIS-VC-SELECT-52 KYRBIS-VC-NOISE-19';
    bundle.finalResponse = drifted;
    writeJson(bundleFile, bundle);
    const recordFile = trialPath(swappedChecks, 'final-candidate', cellId);
    const record = readJson(recordFile);
    record.outcome = 'behavior-failed';
    (record.evidence as Record<string, unknown>).finalResponseSha256 = sha256Hex(drifted);
    record.checks = [
      { id: 'check-1', kind: 'exact-marker-match', passed: false },
      { id: 'check-2', kind: 'exact-marker-match', passed: true },
    ];
    writeJson(recordFile, record);
    assert.throws(
      () => requireReleaseValueReport(path, valueCandidateSha256, valueHead),
      /checks are not reproducible/i,
    );
  } finally {
    rmSync(swappedChecks, { recursive: true, force: true });
  }

  // A recomputed negative transfer overrides a summary that claims none.
  const negativeTransfer = valueTempDirectory();
  try {
    const path = faithfulValueReport(negativeTransfer);
    const cellId = 'vc-memory-recall-fact';
    const bundleFile = bundlePath(negativeTransfer, 'final-candidate', cellId);
    const bundle = readJson(bundleFile);
    bundle.finalResponse = '';
    writeJson(bundleFile, bundle);
    const recordFile = trialPath(negativeTransfer, 'final-candidate', cellId);
    const record = readJson(recordFile);
    record.outcome = 'behavior-failed';
    (record.evidence as Record<string, unknown>).finalResponseSha256 = null;
    record.checks = [
      { id: 'check-1', kind: 'exact-marker-match', passed: false },
      { id: 'check-2', kind: 'state-digest', passed: true },
    ];
    writeJson(recordFile, record);
    assert.throws(
      () => requireReleaseValueReport(path, valueCandidateSha256, valueHead),
      /negative transfer/i,
    );
  } finally {
    rmSync(negativeTransfer, { recursive: true, force: true });
  }
}
