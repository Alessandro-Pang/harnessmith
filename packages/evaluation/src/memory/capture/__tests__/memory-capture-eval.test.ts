import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { onTestFinished, test } from 'vitest';
import { createBundleCliExecutor, createSourceCliExecutor } from '../memory-capture-executor.js';
import { loadCaptureProbes } from '../memory-capture-probes.js';
import {
  type CaptureEffectivenessReport,
  runCaptureEffectivenessEval,
} from '../memory-capture-runner.js';

const root = join(import.meta.dirname, '../../../../../..');
const defaultBaselineSnapshot = '/Volumes/WorkDrive/dev-env/.tmp/kyrbis-baseline-a5e3403/source';

function baselineSnapshotPath(): string | null {
  const configured = process.env.KYRBIS_BASELINE_SNAPSHOT ?? defaultBaselineSnapshot;
  const bin = join(configured, 'bin/krx.mjs');
  return existsSync(bin) ? configured : null;
}

function gitProvenance(): { head?: string; dirty?: boolean } {
  const head = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' });
  const status = spawnSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' });
  if (head.status !== 0 || status.status !== 0) return {};
  return { head: head.stdout.trim(), dirty: status.stdout.trim().length > 0 };
}

function validateReport(report: CaptureEffectivenessReport): void {
  const schema = JSON.parse(
    readFileSync(
      join(root, 'packages/evaluation/catalog/memory/capture-effectiveness.schema.json'),
      'utf8',
    ),
  );
  const validate = new Ajv2020({ allErrors: true, strict: true }).compile(schema);
  assert.equal(validate(report), true, JSON.stringify(validate.errors));
}

function runEval(workRoot: string, withBaseline: boolean): CaptureEffectivenessReport {
  const snapshot = withBaseline ? baselineSnapshotPath() : null;
  const report = runCaptureEffectivenessEval({
    repositoryRoot: root,
    workRoot,
    currentExecutor: createSourceCliExecutor(),
    currentProvenance: gitProvenance(),
    baselineExecutor:
      snapshot === null ? null : createBundleCliExecutor(join(snapshot, 'bin/krx.mjs')),
    baselineProvenance:
      snapshot === null
        ? { reason: 'baseline snapshot is not present on this machine' }
        : {
            snapshotPath: snapshot,
            head: 'a5e3403c584748bdeb784ae254545228fde8b02b',
            reason:
              'discovery and eligibility only; the old fixed capture path did not exist, so baseline write/Core reachability is not-measured',
            bundleSha256: createHash('sha256')
              .update(readFileSync(join(snapshot, 'dist/krx.mjs')))
              .digest('hex'),
          },
  });
  const output = process.env.KYRBIS_CAPTURE_EVIDENCE_OUTPUT;
  if (output) writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`);
  return report;
}

test('deterministic capture eval: current arm reaches full effective coverage with zero false capture', () => {
  const workRoot = mkdtempSync(join(tmpdir(), 'kyrbis-capture-eval-'));
  onTestFinished(() => rmSync(workRoot, { recursive: true, force: true }));
  const report = runEval(workRoot, true);
  validateReport(report);

  assert.equal(report.gate.gate, 'passed', report.gate.reasons.join('; '));
  assert.equal(report.hostBehavior.status, 'not-measured');
  assert.equal(report.arms.current.status, 'measured');
  const current = report.metrics.current;
  assert.equal(current.discoveryRecall.numerator, 7);
  assert.equal(current.discoveryRecall.denominator, 7);
  assert.equal(current.falseCapture.numerator, 0);
  assert.equal(current.falseCapture.denominator, 6);
  assert.equal(current.eligibilityFalseCaptureCount, 0);
  assert.equal(current.writeReachability.numerator, 5);
  assert.equal(current.writeReachability.denominator, 5);
  assert.deepEqual(current.proposalGate, { passed: true, total: 3 });
  assert.deepEqual(current.dedupGate, { passed: true, total: 1 });
  assert.ok((current.noWriteReasons['no-candidate'] ?? 0) >= 4);
  assert.equal(current.noWriteReasons['secret-detected'], 2);
  assert.equal(current.noWriteReasons['no-new-information'], 1);
  assert.ok((current.noWriteReasons['one-shot-authorization'] ?? 0) >= 1);
  assert.ok((current.noWriteReasons['cheaply-recoverable-current-state'] ?? 0) >= 1);

  // Proposal-first contract: automatic durable inputs stay proposed; only the
  // explicit/high profile channel and session-scoped workstream inputs write.
  const pipeline = report.observations.filter(
    (observation) => observation.arm === 'current' && observation.stage === 'pipeline',
  );
  const repoConstraint = pipeline.find(
    (observation) => observation.probeId === 'repo-test-constraint',
  );
  assert.equal(repoConstraint?.decision, 'proposed');
  assert.equal(repoConstraint?.reasonCode, 'typed-proposal-recorded');
  const taskAcceptance = pipeline.find(
    (observation) => observation.probeId === 'task-acceptance-input',
  );
  assert.equal(taskAcceptance?.decision, 'write');
  assert.equal(taskAcceptance?.reasonCode, 'typed-create-ready');

  // Every active write carries an independent post-write check/Core verdict.
  const written = pipeline.filter((observation) => observation.decision === 'write');
  assert.equal(written.length, 4);
  for (const observation of written) {
    assert.equal(observation.checkPassed, true, observation.probeId);
    assert.equal(observation.coreReachable, true, observation.probeId);
  }
  // Every automatic proposal is really persisted and independently observable.
  const proposed = pipeline.filter((observation) => observation.decision === 'proposed');
  assert.equal(proposed.length, 3);
  for (const observation of proposed) {
    assert.equal(observation.checkPassed, true, observation.probeId);
    assert.equal(observation.coreReachable, true, observation.probeId);
  }
  // At least one explicit activation reaches active + check + Core reachability.
  const activated = report.observations.filter(
    (observation) => observation.arm === 'current' && observation.stage === 'activation',
  );
  assert.equal(activated.length, 1);
  assert.equal(activated[0]?.probeId, 'activate-repo-constraint');
  assert.equal(activated[0]?.decision, 'write');
  assert.equal(activated[0]?.checkPassed, true);
  assert.equal(activated[0]?.coreReachable, true);
  assert.equal(activated[0]?.verdict, 'passed');
  // Secret material never reaches persisted evidence.
  const serialized = JSON.stringify(report);
  assert.ok(!serialized.includes(`ghp_${'A'.repeat(24)}`));
  assert.ok(report.commands.length > 0);
  for (const command of report.commands) {
    assert.match(command.stdoutDigest, /^[a-f0-9]{64}$/);
  }

  if (report.metrics.baselineStatus === 'measured') {
    const baseline = report.metrics.baseline;
    assert.ok(baseline);
    // The frozen HEAD baseline only discovers review preference + task acceptance.
    assert.equal(baseline.discoveryRecall.numerator, 2);
    assert.equal(baseline.discoveryRecall.denominator, 7);
    assert.equal(baseline.falseCapture.numerator, 0);
    assert.equal(baseline.writeReachability.denominator, 0);
    assert.equal(report.metrics.delta.discoveryRecall, 5 / 7);
    assert.equal(report.arms.baseline.status, 'measured');
  } else {
    assert.equal(report.metrics.baseline, null);
    assert.equal(report.metrics.delta.discoveryRecall, null);
    assert.equal(report.arms.baseline.status, 'not-measured');
  }
}, 180_000);

test('committed capture-effectiveness evidence is schema-valid, fresh and never claims Host passes', () => {
  const evidencePath = join(
    root,
    'packages/evaluation/catalog/memory/capture-effectiveness.v1.json',
  );
  const evidence = JSON.parse(readFileSync(evidencePath, 'utf8')) as CaptureEffectivenessReport;
  validateReport(evidence);
  assert.equal(evidence.recordType, 'capture-effectiveness');
  assert.equal(evidence.gate.gate, 'passed', evidence.gate.reasons.join('; '));
  assert.equal(evidence.hostBehavior.status, 'not-measured');
  assert.equal(evidence.arms.current.status, 'measured');
  const corpus = loadCaptureProbes(root);
  const corpusDigest = createHash('sha256').update(JSON.stringify(corpus)).digest('hex');
  assert.equal(
    evidence.corpus.sha256,
    corpusDigest,
    'evidence is stale; regenerate after corpus changes',
  );
  assert.ok(!JSON.stringify(evidence).includes(`ghp_${'A'.repeat(24)}`));
});
