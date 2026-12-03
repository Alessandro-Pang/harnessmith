import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, test } from 'vitest';
import { runPromptRouteBenchmark } from '../../benchmarks/prompt-route/prompt-route-benchmark-lib.js';
import {
  evaluationContractDigest,
  evaluationRegistry,
  hostAdapterDigest,
} from '../../suites/registry/eval-suite-registry.js';
import { verifySuiteEvidence, verifySuitePromptRouteEvidence } from '../eval-suite-gate.js';

function temporaryDirectory(): string {
  const path = mkdtempSync(join(tmpdir(), 'kyrbis-prompt-route-gate-'));
  onTestFinished(() => rmSync(path, { force: true, recursive: true }));
  return path;
}

const tamperedDigest = `sha256:${'0'.repeat(64)}`;

test('prompt-route evidence re-runs the benchmark and deep-compares summary and disk reports', () => {
  const report = runPromptRouteBenchmark();
  assert.equal(report.result, 'passed');
  const directory = temporaryDirectory();
  writeFileSync(join(directory, 'prompt-route.json'), `${JSON.stringify(report, null, 2)}\n`);
  assert.deepEqual(verifySuitePromptRouteEvidence(directory, report), report);
});

test('a tampered digest in the embedded or persisted prompt-route report fails closed', () => {
  const report = runPromptRouteBenchmark();
  const embedded = temporaryDirectory();
  writeFileSync(join(embedded, 'prompt-route.json'), `${JSON.stringify(report, null, 2)}\n`);
  for (const field of [
    'corpusDigest',
    'inputDigest',
    'rulesFingerprint',
    'candidateDigest',
  ] as const) {
    assert.throws(
      () => verifySuitePromptRouteEvidence(embedded, { ...report, [field]: tamperedDigest }),
      /prompt-route benchmark does not match/,
      `embedded ${field} tamper must fail`,
    );
  }
  const persisted = temporaryDirectory();
  writeFileSync(
    join(persisted, 'prompt-route.json'),
    `${JSON.stringify({ ...report, candidateDigest: tamperedDigest }, null, 2)}\n`,
  );
  assert.throws(
    () => verifySuitePromptRouteEvidence(persisted, report),
    /prompt-route benchmark does not match/,
  );
  assert.throws(() => verifySuitePromptRouteEvidence(temporaryDirectory(), report));
}, 120_000);

function passingPrefixSummary(promptRoute: ReturnType<typeof runPromptRouteBenchmark>) {
  const now = new Date().toISOString();
  return {
    schemaVersion: 3,
    recordType: 'host-evaluation-suite',
    candidateSha256: 'a'.repeat(64),
    contractSha256: evaluationContractDigest(),
    adapterSha256: hostAdapterDigest('codex'),
    host: {
      adapter: 'codex',
      version: 'codex-cli 1.2.3',
      model: 'gpt-5.6-sol',
      reasoningEffort: 'medium',
    },
    startedAt: now,
    finishedAt: now,
    results: evaluationRegistry().map((entry) => ({
      scenarioId: entry.id,
      outcome: 'passed',
      termination: 'completed',
      attempts: 1,
      transportFailures: 0,
    })),
    result: 'passed',
    circuitOpen: false,
    promptRoute,
  };
}

function verifyWithPromptRoute(summary: unknown, diskReport: unknown): void {
  const directory = temporaryDirectory();
  writeFileSync(join(directory, 'suite-summary.json'), `${JSON.stringify(summary)}\n`);
  writeFileSync(join(directory, 'prompt-route.json'), `${JSON.stringify(diskReport)}\n`);
  verifySuiteEvidence({ directory, candidateSha256: 'a'.repeat(64), maxAgeDays: 7 });
}

test('suite gate re-runs the benchmark before trusting the embedded prompt-route result', {
  timeout: 120_000,
}, () => {
  const report = runPromptRouteBenchmark();
  // A genuine report passes the prompt-route check and only fails later on the
  // (absent) case artifacts, proving the gate got past prompt-route verification.
  assert.throws(
    () => verifyWithPromptRoute(passingPrefixSummary(report), report),
    /Suite artifacts/,
  );
  // A forged passing result with a tampered digest is rejected at the prompt-route
  // check even though the persisted artifact still matches the summary.
  assert.throws(
    () =>
      verifyWithPromptRoute(
        passingPrefixSummary({ ...report, result: 'passed', corpusDigest: tamperedDigest }),
        { ...report, corpusDigest: tamperedDigest },
      ),
    /prompt-route benchmark does not match/,
  );
});
