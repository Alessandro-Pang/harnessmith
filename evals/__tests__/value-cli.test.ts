import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, test } from 'vitest';
import { repositoryRoot } from '../../scripts/evaluation/records/eval-fingerprint.js';
import { readTrialRecords } from '../../scripts/evaluation/value/value-record.js';
import { makeArtifactBindings } from './value-four-arm-fixture.js';

const entry = join(repositoryRoot, 'scripts', 'evaluation', 'value', 'eval-value.ts');

function tempDirectory(): string {
  const path = mkdtempSync(join(tmpdir(), 'kyrbis-value-cli-'));
  onTestFinished(() => rmSync(path, { force: true, recursive: true }));
  return path;
}

function runCli(args: string[], env: NodeJS.ProcessEnv = {}) {
  return spawnSync(process.execPath, ['--import', 'tsx', entry, ...args], {
    cwd: repositoryRoot,
    encoding: 'utf8',
    env: { ...process.env, ...env },
    timeout: 120_000,
  });
}

function artifactArgs(directory: string) {
  const { options } = makeArtifactBindings(directory);
  return [
    '--baseline-artifact',
    options.baselineArtifact,
    '--baseline-sha256',
    options.baselineSha256,
    '--candidate-artifact',
    options.candidateArtifact,
    '--candidate-sha256',
    options.candidateSha256,
    '--model',
    'test-model',
  ];
}

test('CLI exposes digest/plan/run/report without requiring package.json scripts', () => {
  const result = runCli(['--help']);
  assert.equal(result.status, 0, result.stderr);
  for (const command of ['digest', 'plan', 'run', 'report']) {
    assert.match(result.stdout, new RegExp(command, 'u'));
  }
  const runHelp = runCli(['run', '--help']);
  assert.equal(runHelp.status, 0, runHelp.stderr);
  assert.match(runHelp.stdout, /--baseline-artifact/u);
  assert.match(runHelp.stdout, /--candidate-sha256/u);
  assert.match(runHelp.stdout, /--output-dir/u);
});

test('digest and plan commands emit the frozen contract and the full arm×cell matrix', () => {
  const digest = runCli(['digest']);
  assert.equal(digest.status, 0, digest.stderr);
  const digestPayload = JSON.parse(digest.stdout) as {
    corpusDigest: string;
    evaluatorContractSha256: string;
    cellDigests: Record<string, string>;
    freeze: { status: string };
  };
  assert.match(digestPayload.corpusDigest, /^[a-f0-9]{64}$/u);
  assert.match(digestPayload.evaluatorContractSha256, /^[a-f0-9]{64}$/u);
  assert.equal(Object.keys(digestPayload.cellDigests).length, 20);
  assert.equal(digestPayload.freeze.status, 'proposed');
  const plan = runCli(['plan']);
  assert.equal(plan.status, 0, plan.stderr);
  const planPayload = JSON.parse(plan.stdout) as {
    trials: { trialId: string; armId: string; heldOut: boolean; budget: { maxTurns: number } }[];
    capabilities: Record<string, { memoryRead: boolean; task: boolean }>;
  };
  assert.equal(planPayload.trials.length, 80);
  assert.equal(planPayload.capabilities['no-memory']?.memoryRead, false);
  assert.equal(planPayload.capabilities['simple-fulltext']?.task, false);
  assert.equal(planPayload.capabilities['final-candidate']?.task, true);
  assert.ok(planPayload.trials.every((trial) => trial.budget.maxTurns >= 1));
});

test('run rejects unauthorized digests, arm mixing, and reused output directories', () => {
  const directory = tempDirectory();
  const { options } = makeArtifactBindings(directory);
  const args = artifactArgs(directory);
  const outputDir = join(directory, 'out');
  const mismatch = runCli([
    'run',
    '--baseline-artifact',
    options.baselineArtifact,
    '--baseline-sha256',
    '0'.repeat(64),
    '--candidate-artifact',
    options.candidateArtifact,
    '--candidate-sha256',
    options.candidateSha256,
    '--model',
    'test-model',
    '--output-dir',
    outputDir,
  ]);
  assert.equal(mismatch.status, 1);
  assert.match(mismatch.stderr, /SHA-256 mismatch/u);
  const mixing = runCli([
    'run',
    '--baseline-artifact',
    options.candidateArtifact,
    '--baseline-sha256',
    options.candidateSha256,
    '--candidate-artifact',
    options.candidateArtifact,
    '--candidate-sha256',
    options.candidateSha256,
    '--model',
    'test-model',
    '--output-dir',
    join(directory, 'out-mix'),
  ]);
  assert.equal(mixing.status, 1);
  assert.match(mixing.stderr, /must differ/u);
  mkdirSync(outputDir);
  const reused = runCli(['run', ...args, '--output-dir', outputDir]);
  assert.equal(reused.status, 1);
  const relative = runCli(['run', ...args, '--output-dir', 'relative-out']);
  assert.equal(relative.status, 1);
  assert.match(relative.stderr, /absolute/u);
});

test('without a real Codex Host the run records not-measured trials and an inconclusive report', () => {
  const directory = tempDirectory();
  const emptyBin = join(directory, 'empty-bin');
  mkdirSync(emptyBin);
  const outputDir = join(directory, 'runs');
  const result = runCli(['run', ...artifactArgs(directory), '--output-dir', outputDir], {
    PATH: emptyBin,
  });
  assert.equal(result.status, 1, result.stderr);
  const report = JSON.parse(result.stdout) as {
    result: string;
    arms: {
      armId: string;
      original: { product: { successRate: number | null } };
      heldOut: { product: { successRate: number | null } };
    }[];
    inconclusive: { outcome: string; reasonCode: string }[];
  };
  assert.equal(report.result, 'inconclusive');
  assert.equal(report.arms.length, 4);
  for (const arm of report.arms) {
    assert.equal(arm.original.product.successRate, null);
    assert.equal(arm.heldOut.product.successRate, null);
  }
  assert.equal(report.inconclusive.length, 80);
  assert.ok(report.inconclusive.every((entry) => entry.outcome === 'not-measured'));
  assert.ok(report.inconclusive.every((entry) => entry.reasonCode === 'transport-unavailable'));
  const records = readTrialRecords(outputDir);
  assert.equal(records.length, 80);
  assert.ok(records.every((record) => record.outcome === 'not-measured'));
  assert.ok(records.every((record) => record.cost.inputTokens === 'not-measured'));
  assert.ok(
    records.every(
      (record) =>
        record.installedPackageSha256 === null ||
        record.armId === 'current-harness' ||
        record.armId === 'final-candidate',
    ),
  );
  const reportFile = JSON.parse(readFileSync(join(outputDir, 'value-report.json'), 'utf8')) as {
    result: string;
  };
  assert.equal(reportFile.result, 'inconclusive');
  const rebuilt = runCli(['report', ...artifactArgs(directory), '--runs-dir', outputDir]);
  assert.equal(rebuilt.status, 1);
  const rebuiltReport = JSON.parse(rebuilt.stdout) as { result: string };
  assert.equal(rebuiltReport.result, 'inconclusive');
});

test('report refuses to mix historical digests and demands a four-arm re-run', () => {
  const directory = tempDirectory();
  const emptyBin = join(directory, 'empty-bin');
  mkdirSync(emptyBin);
  const outputDir = join(directory, 'runs');
  const run = runCli(['run', ...artifactArgs(directory), '--output-dir', outputDir], {
    PATH: emptyBin,
  });
  assert.equal(run.status, 1, run.stderr);
  const recordPath = join(outputDir, 'trials', 'current-harness', 'vc-memory-recall-fact.json');
  const record = JSON.parse(readFileSync(recordPath, 'utf8')) as Record<string, unknown>;
  record.corpusDigest = '9'.repeat(64);
  writeFileSync(recordPath, `${JSON.stringify(record, null, 2)}\n`);
  const report = runCli(['report', ...artifactArgs(directory), '--runs-dir', outputDir]);
  assert.equal(report.status, 1);
  const payload = JSON.parse(report.stdout) as {
    result: string;
    contractConsistency: string;
    rerunAllArms: boolean;
    arms: unknown[];
  };
  assert.equal(payload.result, 'stale-contract');
  assert.equal(payload.contractConsistency, 'mixed-digests-forbidden');
  assert.equal(payload.rerunAllArms, true);
  assert.deepEqual(payload.arms, []);
});
