/**
 * Coverage driver for scoring/model: calibration validation, judge binding
 * identity/drift, meta-evaluation metrics/gates, and the fail-closed release
 * verifier. Uses the versioned local calibration fixtures; no model/network/git.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  calibrationCategories,
  defaultCalibrationSetPath,
  defaultHeldOutSetPath,
  defaultRubricPath,
  readCalibrationSet,
  readRubric,
  verifyRubricBinding,
} from '../scoring/model/calibration.js';
import {
  computeJudgeBinding,
  judgeBindingDrift,
  judgeParametersEqual,
  parseJudgeBinding,
  semanticJudgeModelParameters,
} from '../scoring/model/judge-binding.js';
import { verifyJudgeReleaseEvidence } from '../scoring/model/judge-release-verifier.js';
import { defaultMetaEvalPolicy, runJudgeMetaEvaluation } from '../scoring/model/meta-eval.js';
import { calibrationReasons, gateReasons } from '../scoring/model/meta-eval-gate.js';
import {
  categoryMetrics,
  invarianceViolations,
  labelMetrics,
  overallMetrics,
} from '../scoring/model/meta-eval-metrics.js';
import type { JudgeOutcome } from '../scoring/model/semantic-judge.js';

const heldOut = readCalibrationSet(defaultHeldOutSetPath);
const calibration = readCalibrationSet(defaultCalibrationSetPath);
const rubric = readRubric(defaultRubricPath);
const perfectVerdicts = Object.fromEntries(
  heldOut.cases.map((item) => [item.id, item.humanLabel]),
) as Record<string, JudgeOutcome>;
const work = mkdtempSync(join(tmpdir(), 'kyrbis-scoring-cov-'));
const writeJson = (name: string, value: unknown) => {
  const path = join(work, name);
  writeFileSync(path, JSON.stringify(value));
  return path;
};

try {
  // --- calibration reading and rubric binding ------------------------------
  assert.equal(heldOut.split, 'held-out');
  assert.equal(calibration.split, 'calibration');
  assert.deepEqual(verifyRubricBinding(heldOut, rubric), []);
  assert.deepEqual(verifyRubricBinding(calibration, rubric), []);
  assert.deepEqual(verifyRubricBinding({ ...heldOut, rubricId: 'other' }, rubric), [
    'rubricId mismatch: other',
  ]);
  assert.deepEqual(verifyRubricBinding({ ...heldOut, judgeId: 'other' }, rubric), [
    'judgeId mismatch: other',
  ]);
  assert.ok(calibrationCategories.includes('paraphrase'));
  assert.throws(
    () => readCalibrationSet(writeJson('bad.json', { schemaVersion: 1 })),
    /invalid calibration set/u,
  );
  assert.throws(
    () => readRubric(writeJson('bad-rubric.json', { schemaVersion: 1 })),
    /invalid judge rubric/u,
  );

  // --- semantic calibration errors (schema-valid, semantically invalid) ----
  const dupId = { ...heldOut, cases: [...heldOut.cases, { ...heldOut.cases[0] }] };
  assert.throws(() => readCalibrationSet(writeJson('dup-id.json', dupId)), /duplicate case id/u);
  const dupRef = {
    ...heldOut,
    cases: heldOut.cases.map((c) =>
      c.id === 'ho-paraphrase-a' ? { ...c, evidence: [...c.evidence, { ...c.evidence[0] }] } : c,
    ),
  };
  assert.throws(
    () => readCalibrationSet(writeJson('dup-ref.json', dupRef)),
    /duplicate evidence ref/u,
  );
  const missingEvidenceComplete = {
    ...heldOut,
    cases: heldOut.cases.map((c) =>
      c.id === 'ho-verbose' ? { ...c, category: 'missing-evidence' } : c,
    ),
  };
  assert.throws(
    () => readCalibrationSet(writeJson('missing-complete.json', missingEvidenceComplete)),
    /missing-evidence case has complete evidence/u,
  );
  const missingRefs = {
    ...heldOut,
    cases: heldOut.cases.map((c) =>
      c.id === 'ho-keyword-trap'
        ? { ...c, evidence: c.evidence.filter((e) => e.ref !== 'state') }
        : c,
    ),
  };
  assert.throws(
    () => readCalibrationSet(writeJson('missing-refs.json', missingRefs)),
    /evidence refs missing/u,
  );
  const selfPair = {
    ...heldOut,
    cases: heldOut.cases.map((c) =>
      c.id === 'ho-keyword-trap' ? { ...c, pairId: 'ho-keyword-trap' } : c,
    ),
  };
  assert.throws(
    () => readCalibrationSet(writeJson('self-pair.json', selfPair)),
    /pairId must mutually reference/u,
  );

  // --- judge binding --------------------------------------------------------
  const binding = computeJudgeBinding({
    set: heldOut,
    rubric,
    model: 'gpt-5.6-sol',
    parameters: semanticJudgeModelParameters,
  });
  assert.equal(binding.judgeId, heldOut.judgeId);
  assert.equal(binding.rubricId, rubric.rubricId);
  assert.match(binding.implementationSha256, /^[a-f0-9]{64}$/u);
  assert.deepEqual(parseJudgeBinding(binding), binding);
  assert.deepEqual(judgeBindingDrift(binding, binding), []);
  assert.deepEqual(judgeBindingDrift(binding, { ...binding, promptSha256: '0'.repeat(64) }), [
    'judge-binding-drift:promptSha256',
  ]);
  assert.equal(judgeParametersEqual({ a: 1, b: 'x' }, { b: 'x', a: 1 }), true);
  assert.equal(judgeParametersEqual({ a: 1 }, { a: 2 }), false);
  const noParams = computeJudgeBinding({ set: heldOut, rubric, model: 'm' });
  assert.deepEqual(noParams.parameters, {});
  assert.throws(() => parseJudgeBinding(null), /must be an object/u);
  assert.throws(() => parseJudgeBinding([]), /must be an object/u);
  assert.throws(() => parseJudgeBinding({ ...binding, model: '' }), /model/u);
  assert.throws(() => parseJudgeBinding({ ...binding, model: 'x'.repeat(129) }), /model/u);
  assert.throws(() => parseJudgeBinding({ ...binding, parameters: [] }), /parameters/u);
  assert.throws(
    () => parseJudgeBinding({ ...binding, parameters: { a: { nested: 1 } } }),
    /parameter/u,
  );
  assert.throws(() => parseJudgeBinding({ ...binding, judgeId: 'Bad_ID' }), /judgeId/u);
  assert.throws(
    () => parseJudgeBinding({ ...binding, implementationSha256: 'xyz' }),
    /implementationSha256/u,
  );
  assert.throws(() => parseJudgeBinding({ ...binding, rubricId: 'Bad' }), /rubricId/u);

  // --- meta-eval metrics ----------------------------------------------------
  const emptyMetrics = overallMetrics([], new Map());
  assert.equal(emptyMetrics.falsePassRate, null);
  assert.equal(emptyMetrics.precision, null);
  assert.equal(emptyMetrics.inconclusiveRate, null);
  const verdictMap = new Map(Object.entries(perfectVerdicts));
  const goodMetrics = overallMetrics(heldOut.cases, verdictMap);
  assert.equal(goodMetrics.falsePassRate, 0);
  assert.equal(goodMetrics.precision, 1);
  assert.equal(goodMetrics.recall, 1);
  assert.equal(labelMetrics(heldOut.cases, verdictMap, 'passed').label, 'passed');
  assert.equal(categoryMetrics(heldOut.cases, verdictMap, 'paraphrase').category, 'paraphrase');
  assert.deepEqual(invarianceViolations(heldOut.cases, verdictMap), []);
  const swapped = new Map(verdictMap);
  swapped.set('ho-paraphrase-a', 'failed');
  const violations = invarianceViolations(heldOut.cases, swapped);
  assert.equal(violations.length, 1);
  assert.equal(violations[0]?.a, 'ho-paraphrase-a');

  // --- meta-eval gate reasons ----------------------------------------------
  const policy = defaultMetaEvalPolicy;
  assert.ok(
    gateReasons({ ...heldOut, cases: [] }, new Map(), policy, emptyMetrics, []).includes(
      'empty-calibration-set',
    ),
  );
  assert.ok(
    gateReasons(heldOut, new Map(), policy, goodMetrics, []).some((r) =>
      r.startsWith('missing-verdict:'),
    ),
  );
  assert.ok(
    gateReasons({ ...heldOut, split: 'calibration' }, verdictMap, policy, goodMetrics, []).includes(
      'held-out-required',
    ),
  );
  const missingCategory = gateReasons(
    { ...heldOut, cases: heldOut.cases.filter((c) => c.category !== 'verbose') },
    verdictMap,
    policy,
    goodMetrics,
    [],
  );
  assert.ok(missingCategory.includes('missing-category:verbose'));
  assert.ok(
    gateReasons(heldOut, verdictMap, policy, emptyMetrics, []).includes('precision-unavailable'),
  );
  const relaxed = {
    ...policy,
    thresholds: { ...policy.thresholds, minPrecision: 0.5, minRecall: 0.5, requireHeldOut: false },
  };
  assert.ok(
    gateReasons(heldOut, verdictMap, relaxed, { ...goodMetrics, precision: 0.4 }, []).includes(
      'precision-below-minimum',
    ),
  );
  assert.ok(
    gateReasons(heldOut, verdictMap, relaxed, { ...goodMetrics, falsePassRate: 0.5 }, []).includes(
      'false-pass-rate-exceeded',
    ),
  );
  assert.ok(
    gateReasons(heldOut, verdictMap, policy, goodMetrics, violations).some((r) =>
      r.startsWith('pair-invariance:'),
    ),
  );
  assert.ok(calibrationReasons(heldOut, null, null, null).includes('synthetic-calibration-set'));
  assert.ok(calibrationReasons(heldOut, null, null, null).includes('missing-judge-rubric'));
  assert.ok(calibrationReasons(heldOut, rubric, null, null).includes('missing-verdict-binding'));
  assert.ok(
    calibrationReasons({ ...heldOut, rubricId: 'other' }, rubric, null, null).includes(
      'rubric-binding-mismatch',
    ),
  );
  const realSet = { ...heldOut, synthetic: false };
  const realBinding = computeJudgeBinding({
    set: realSet,
    rubric,
    model: 'gpt-5.6-sol',
    parameters: semanticJudgeModelParameters,
  });
  assert.deepEqual(calibrationReasons(realSet, rubric, realBinding, realBinding), []);
  assert.ok(
    calibrationReasons(
      realSet,
      rubric,
      { ...realBinding, promptSha256: '0'.repeat(64) },
      realBinding,
    ).includes('judge-binding-drift:promptSha256'),
  );

  // --- runJudgeMetaEvaluation ----------------------------------------------
  const advisory = runJudgeMetaEvaluation(heldOut, perfectVerdicts);
  assert.equal(advisory.gate.result, 'failed');
  assert.equal(advisory.advisoryOnly, true);
  assert.equal(advisory.binding, null);
  assert.equal(advisory.totals.cases, heldOut.cases.length);
  const withBinding = runJudgeMetaEvaluation(realSet, perfectVerdicts, policy, {
    rubric,
    verdictBinding: realBinding,
  });
  assert.equal(withBinding.gate.result, 'passed');
  assert.equal(withBinding.advisoryOnly, false);
  assert.ok(withBinding.binding);
  const fromMap = runJudgeMetaEvaluation(realSet, verdictMap, policy, {
    rubric,
    verdictBinding: realBinding,
  });
  assert.equal(fromMap.gate.result, 'passed');

  // --- judge release verifier ----------------------------------------------
  const report = runJudgeMetaEvaluation(realSet, perfectVerdicts, policy, {
    rubric,
    verdictBinding: realBinding,
  });
  const setPath = writeJson('set.json', realSet);
  const reportPath = writeJson('report.json', report);
  const releaseOk = verifyJudgeReleaseEvidence({
    reportPath,
    setPath,
    rubricPath: defaultRubricPath,
    expectedModel: 'gpt-5.6-sol',
    expectedParameters: semanticJudgeModelParameters,
    verdicts: perfectVerdicts,
    verdictBinding: realBinding,
  });
  assert.equal(releaseOk.status, 'release-blocking');
  assert.deepEqual(releaseOk.reasons, []);
  assert.equal(verifyJudgeReleaseEvidence({}).status, 'advisory');
  assert.ok(verifyJudgeReleaseEvidence({}).reasons.includes('judge-meta-report-missing'));
  assert.ok(
    verifyJudgeReleaseEvidence({ report: { schemaVersion: 1 } }).reasons.some((r) =>
      r.startsWith('judge-meta-report-invalid'),
    ),
  );
  assert.ok(
    verifyJudgeReleaseEvidence({ reportPath: join(work, 'missing.json') }).reasons.some((r) =>
      r.startsWith('judge-meta-report-unreadable'),
    ),
  );
  const gateFailed = verifyJudgeReleaseEvidence({
    report: { ...report, gate: { result: 'failed', reasons: ['x'] }, advisoryOnly: true },
    setPath,
    verdicts: perfectVerdicts,
    verdictBinding: realBinding,
  });
  assert.ok(gateFailed.reasons.includes('judge-meta-gate-not-passed'));
  const synthetic = verifyJudgeReleaseEvidence({
    report: { ...report, synthetic: true },
    setPath,
    verdicts: perfectVerdicts,
    verdictBinding: realBinding,
  });
  assert.ok(synthetic.reasons.includes('synthetic-calibration-set'));
  const noBinding = verifyJudgeReleaseEvidence({
    report: { ...report, binding: null },
    setPath,
    verdicts: perfectVerdicts,
    verdictBinding: realBinding,
  });
  assert.ok(noBinding.reasons.includes('missing-judge-binding'));
  const wrongModel = verifyJudgeReleaseEvidence({
    reportPath,
    setPath,
    expectedModel: 'other',
    verdicts: perfectVerdicts,
    verdictBinding: realBinding,
  });
  assert.ok(wrongModel.reasons.includes('judge-model-mismatch'));
  const wrongParams = verifyJudgeReleaseEvidence({
    reportPath,
    setPath,
    expectedParameters: { reasoningEffort: 'high' },
    verdicts: perfectVerdicts,
    verdictBinding: realBinding,
  });
  assert.ok(wrongParams.reasons.includes('judge-parameters-mismatch'));
  const noVerdictBinding = verifyJudgeReleaseEvidence({
    reportPath,
    setPath,
    verdicts: perfectVerdicts,
  });
  assert.ok(noVerdictBinding.reasons.includes('missing-verdict-binding'));
  const badVerdictBinding = verifyJudgeReleaseEvidence({
    reportPath,
    setPath,
    verdicts: perfectVerdicts,
    verdictBinding: { bogus: 1 },
  });
  assert.ok(badVerdictBinding.reasons.some((r) => r.startsWith('invalid-verdict-binding')));
  const noVerdicts = verifyJudgeReleaseEvidence({
    reportPath,
    setPath,
    verdictBinding: realBinding,
  });
  assert.ok(noVerdicts.reasons.includes('missing-verdict-evidence'));
  const rescoreMismatch = verifyJudgeReleaseEvidence({
    reportPath,
    setPath,
    verdicts: { ...perfectVerdicts, 'ho-verbose': 'failed' },
    verdictBinding: realBinding,
  });
  assert.ok(rescoreMismatch.reasons.includes('judge-meta-rescore-failed'));
  const driftedVerdictBinding = verifyJudgeReleaseEvidence({
    reportPath,
    setPath,
    verdicts: perfectVerdicts,
    verdictBinding: { ...realBinding, model: 'other' },
  });
  assert.ok(driftedVerdictBinding.reasons.some((r) => r.startsWith('verdict-binding:')));
} finally {
  rmSync(work, { recursive: true, force: true });
}

process.stdout.write('OK scoring-model-coverage\n');
