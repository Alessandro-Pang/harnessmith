import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import {
  defaultHeldOutSetPath,
  defaultRubricPath,
  readCalibrationSet,
  readRubric,
} from '../../scoring/model/calibration.js';
import { computeJudgeBinding } from '../../scoring/model/judge-binding.js';
import { runJudgeMetaCli } from '../judge-meta.js';

test('judge meta CLI keeps synthetic verdict evidence without a binding advisory-only', () => {
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-judge-meta-cli-'));
  try {
    const set = readCalibrationSet(defaultHeldOutSetPath);
    const verdictsPath = join(root, 'verdicts.json');
    const outputPath = join(root, 'report.json');
    writeFileSync(
      verdictsPath,
      JSON.stringify({
        verdicts: Object.fromEntries(set.cases.map((item) => [item.id, item.humanLabel])),
      }),
    );
    const result = runJudgeMetaCli({ verdictsPath, outputPath });
    assert.equal(result.exitCode, 1);
    const report = JSON.parse(readFileSync(outputPath, 'utf8')) as {
      split: string;
      synthetic: boolean;
      binding: unknown;
      verdictBinding: unknown;
      gate: { result: string; reasons: string[] };
      advisoryOnly: boolean;
    };
    assert.equal(report.split, 'held-out');
    assert.equal(report.synthetic, true);
    assert.equal(report.verdictBinding, null);
    assert.ok(report.binding);
    assert.equal(report.gate.result, 'failed');
    assert.ok(report.gate.reasons.includes('synthetic-calibration-set'));
    assert.ok(report.gate.reasons.includes('missing-verdict-binding'));
    assert.equal(report.advisoryOnly, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('judge meta CLI binds a declared judge identity and reports drift fail-closed', () => {
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-judge-meta-cli-binding-'));
  try {
    const set = readCalibrationSet(defaultHeldOutSetPath);
    const rubric = readRubric(defaultRubricPath);
    const binding = computeJudgeBinding({ set, rubric, model: 'gpt-5.6-sol' });
    const verdicts = Object.fromEntries(set.cases.map((item) => [item.id, item.humanLabel]));
    const verdictsPath = join(root, 'verdicts.json');
    writeFileSync(verdictsPath, JSON.stringify({ binding, verdicts }));
    const bound = runJudgeMetaCli({ verdictsPath });
    assert.equal(bound.exitCode, 1);
    assert.deepEqual(bound.report.verdictBinding, binding);
    assert.ok(!bound.report.gate.reasons.includes('missing-verdict-binding'));
    assert.ok(
      !bound.report.gate.reasons.some((reason) => reason.startsWith('judge-binding-drift')),
    );
    // Synthetic fixtures still block a release-blocking pass.
    assert.ok(bound.report.gate.reasons.includes('synthetic-calibration-set'));
    assert.equal(bound.report.advisoryOnly, true);
    const driftedPath = join(root, 'drifted.json');
    writeFileSync(
      driftedPath,
      JSON.stringify({
        binding: { ...binding, promptSha256: 'a'.repeat(64) },
        verdicts,
      }),
    );
    const drifted = runJudgeMetaCli({ verdictsPath: driftedPath });
    assert.equal(drifted.exitCode, 1);
    assert.ok(drifted.report.gate.reasons.includes('judge-binding-drift:promptSha256'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('judge meta CLI rejects a malformed judge binding instead of guessing', () => {
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-judge-meta-cli-bad-binding-'));
  try {
    const set = readCalibrationSet(defaultHeldOutSetPath);
    const verdictsPath = join(root, 'verdicts.json');
    writeFileSync(
      verdictsPath,
      JSON.stringify({
        binding: { judgeId: 'semantic-review-strict' },
        verdicts: Object.fromEntries(set.cases.map((item) => [item.id, item.humanLabel])),
      }),
    );
    assert.throws(() => runJudgeMetaCli({ verdictsPath }), /judge binding/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('judge meta CLI fails closed on missing verdicts', () => {
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-judge-meta-missing-'));
  try {
    const verdictsPath = join(root, 'verdicts.json');
    writeFileSync(verdictsPath, JSON.stringify({ verdicts: { missing: 'passed' } }));
    const result = runJudgeMetaCli({ verdictsPath });
    assert.equal(result.exitCode, 1);
    assert.equal(result.report.gate.result, 'failed');
    assert.ok(result.report.gate.reasons.includes('missing-verdict:ho-paraphrase-a'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
