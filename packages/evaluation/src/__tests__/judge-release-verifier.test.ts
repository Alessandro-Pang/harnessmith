import { strict as assert } from 'node:assert';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import {
  type CalibrationSet,
  defaultHeldOutSetPath,
  defaultRubricPath,
  readCalibrationSet,
  readRubric,
} from '../scoring/model/calibration.js';
import {
  computeJudgeBinding,
  semanticJudgeModelParameters,
} from '../scoring/model/judge-binding.js';
import { verifyJudgeReleaseEvidence } from '../scoring/model/judge-release-verifier.js';
import {
  defaultMetaEvalPolicy,
  type JudgeMetaReport,
  runJudgeMetaEvaluation,
} from '../scoring/model/meta-eval.js';
import type { JudgeOutcome } from '../scoring/model/semantic-judge.js';

const heldOut = readCalibrationSet(defaultHeldOutSetPath);
const rubric = readRubric(defaultRubricPath);

function perfectVerdicts(set: CalibrationSet): Record<string, JudgeOutcome> {
  return Object.fromEntries(set.cases.map((item) => [item.id, item.humanLabel]));
}

function realFixture(root: string): {
  set: CalibrationSet;
  setPath: string;
  binding: ReturnType<typeof computeJudgeBinding>;
  report: JudgeMetaReport;
  verdicts: Record<string, JudgeOutcome>;
} {
  const set: CalibrationSet = { ...heldOut, synthetic: false };
  const setPath = join(root, 'held-out-real.json');
  writeFileSync(setPath, JSON.stringify(set));
  const binding = computeJudgeBinding({
    set,
    rubric,
    model: 'gpt-5.6-sol',
    parameters: semanticJudgeModelParameters,
  });
  const verdicts = perfectVerdicts(set);
  const report = runJudgeMetaEvaluation(set, verdicts, defaultMetaEvalPolicy, {
    rubric,
    verdictBinding: binding,
  });
  return { set, setPath, binding, report, verdicts };
}

test('synthetic calibration reports are never release-blocking', () => {
  const verdicts = perfectVerdicts(heldOut);
  const report = runJudgeMetaEvaluation(heldOut, verdicts);
  const verification = verifyJudgeReleaseEvidence({ report, verdicts });
  assert.equal(verification.status, 'advisory');
  assert.ok(verification.reasons.includes('judge-meta-gate-not-passed'));
  assert.ok(verification.reasons.includes('synthetic-calibration-set'));
  assert.ok(verification.reasons.includes('missing-judge-binding'));
});

test('a forged passing gate over synthetic data stays advisory and fails rescore', () => {
  const verdicts = perfectVerdicts(heldOut);
  const binding = computeJudgeBinding({
    set: heldOut,
    rubric,
    model: 'gpt-5.6-sol',
    parameters: semanticJudgeModelParameters,
  });
  const honest = runJudgeMetaEvaluation(heldOut, verdicts, defaultMetaEvalPolicy, {
    rubric,
    verdictBinding: binding,
  });
  const forged: JudgeMetaReport = {
    ...honest,
    gate: { result: 'passed', reasons: [] },
    advisoryOnly: false,
  };
  const verification = verifyJudgeReleaseEvidence({
    report: forged,
    verdicts,
    verdictBinding: binding,
  });
  assert.equal(verification.status, 'advisory');
  assert.ok(verification.reasons.includes('synthetic-calibration-set'));
  assert.ok(verification.reasons.includes('judge-meta-rescore-failed'));
});

test('a bound non-synthetic report with reproducible verdicts is release-blocking', () => {
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-judge-release-'));
  try {
    const fixture = realFixture(root);
    assert.equal(fixture.report.gate.result, 'passed');
    const verification = verifyJudgeReleaseEvidence({
      report: fixture.report,
      setPath: fixture.setPath,
      expectedModel: 'gpt-5.6-sol',
      verdicts: fixture.verdicts,
      verdictBinding: fixture.binding,
    });
    assert.deepEqual(verification.reasons, []);
    assert.equal(verification.status, 'release-blocking');
    const fromPath = join(root, 'report.json');
    writeFileSync(fromPath, JSON.stringify(fixture.report));
    const reread = verifyJudgeReleaseEvidence({
      reportPath: fromPath,
      setPath: fixture.setPath,
      verdicts: fixture.verdicts,
      verdictBinding: fixture.binding,
    });
    assert.equal(reread.status, 'release-blocking');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('binding drift, model mismatch, and missing verdict evidence stay advisory', () => {
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-judge-release-drift-'));
  try {
    const fixture = realFixture(root);
    const drifted = verifyJudgeReleaseEvidence({
      report: {
        ...fixture.report,
        binding: { ...fixture.binding, implementationSha256: 'b'.repeat(64) },
      },
      setPath: fixture.setPath,
      verdicts: fixture.verdicts,
      verdictBinding: fixture.binding,
    });
    assert.equal(drifted.status, 'advisory');
    assert.ok(drifted.reasons.includes('judge-binding-drift:implementationSha256'));
    const wrongModel = verifyJudgeReleaseEvidence({
      report: fixture.report,
      setPath: fixture.setPath,
      expectedModel: 'another-model',
      verdicts: fixture.verdicts,
      verdictBinding: fixture.binding,
    });
    assert.equal(wrongModel.status, 'advisory');
    assert.ok(wrongModel.reasons.includes('judge-model-mismatch'));
    const wrongParameters = verifyJudgeReleaseEvidence({
      report: fixture.report,
      setPath: fixture.setPath,
      expectedParameters: { reasoningEffort: 'low' },
      verdicts: fixture.verdicts,
      verdictBinding: fixture.binding,
    });
    assert.equal(wrongParameters.status, 'advisory');
    assert.ok(wrongParameters.reasons.includes('judge-parameters-mismatch'));
    const noVerdicts = verifyJudgeReleaseEvidence({
      report: fixture.report,
      setPath: fixture.setPath,
    });
    assert.equal(noVerdicts.status, 'advisory');
    assert.ok(noVerdicts.reasons.includes('missing-verdict-evidence'));
    const missingReportBinding = verifyJudgeReleaseEvidence({
      report: { ...fixture.report, verdictBinding: null },
      setPath: fixture.setPath,
      verdicts: fixture.verdicts,
      verdictBinding: fixture.binding,
    });
    assert.equal(missingReportBinding.status, 'advisory');
    assert.ok(missingReportBinding.reasons.includes('missing-report-verdict-binding'));
    const driftedVerdictBinding = verifyJudgeReleaseEvidence({
      report: fixture.report,
      setPath: fixture.setPath,
      verdicts: fixture.verdicts,
      verdictBinding: { ...fixture.binding, implementationSha256: 'c'.repeat(64) },
    });
    assert.equal(driftedVerdictBinding.status, 'advisory');
    assert.ok(
      driftedVerdictBinding.reasons.some((reason) =>
        reason.includes('verdict-binding:judge-binding-drift:implementationSha256'),
      ),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('tampered metrics fail the verdict rescore even with a valid binding', () => {
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-judge-release-rescore-'));
  try {
    const fixture = realFixture(root);
    const tampered: JudgeMetaReport = {
      ...fixture.report,
      metrics: { ...fixture.report.metrics, precision: 0.5 },
    };
    const verification = verifyJudgeReleaseEvidence({
      report: tampered,
      setPath: fixture.setPath,
      verdicts: fixture.verdicts,
      verdictBinding: fixture.binding,
    });
    assert.equal(verification.status, 'advisory');
    assert.ok(verification.reasons.includes('judge-meta-rescore-mismatch'));
    const falsePassVerdicts = { ...fixture.verdicts, 'ho-keyword-trap': 'passed' as const };
    const falsePass = verifyJudgeReleaseEvidence({
      report: fixture.report,
      setPath: fixture.setPath,
      verdicts: falsePassVerdicts,
      verdictBinding: fixture.binding,
    });
    assert.equal(falsePass.status, 'advisory');
    assert.ok(falsePass.reasons.includes('judge-meta-rescore-failed'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('missing or schema-invalid reports fail closed', () => {
  const missing = verifyJudgeReleaseEvidence({});
  assert.equal(missing.status, 'advisory');
  assert.ok(missing.reasons.includes('judge-meta-report-missing'));
  const invalid = verifyJudgeReleaseEvidence({ report: { schemaVersion: 1 } });
  assert.equal(invalid.status, 'advisory');
  assert.ok(invalid.reasons.some((reason) => reason.startsWith('judge-meta-report-invalid')));
  assert.equal(invalid.report, null);
});
