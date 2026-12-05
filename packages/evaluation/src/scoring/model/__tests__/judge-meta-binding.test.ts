import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { AnySchema } from 'ajv';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { test } from 'vitest';
import {
  type CalibrationSet,
  defaultHeldOutSetPath,
  defaultRubricPath,
  readCalibrationSet,
  readRubric,
} from '../calibration.js';
import { computeJudgeBinding } from '../judge-binding.js';
import {
  defaultMetaEvalPolicy,
  type JudgeMetaReport,
  runJudgeMetaEvaluation,
} from '../meta-eval.js';
import type { JudgeOutcome } from '../semantic-judge.js';

const heldOut = readCalibrationSet(defaultHeldOutSetPath);
const rubric = readRubric(defaultRubricPath);

function perfectVerdicts(set: CalibrationSet): Map<string, JudgeOutcome> {
  return new Map(set.cases.map((item) => [item.id, item.humanLabel]));
}

function validateReport(report: JudgeMetaReport): void {
  const schema = JSON.parse(
    readFileSync(
      fileURLToPath(
        new URL('../../../../judges/schemas/judge-meta-report.schema.json', import.meta.url),
      ),
      'utf8',
    ),
  ) as AnySchema;
  const validate = new Ajv2020({ allErrors: true, strict: true }).compile(schema);
  assert.ok(validate(report), `meta report violates schema: ${JSON.stringify(validate.errors)}`);
}

test('a perfect judge on synthetic held-out data stays advisory-only, never release-blocking', () => {
  const report = runJudgeMetaEvaluation(heldOut, perfectVerdicts(heldOut));
  validateReport(report);
  // Metrics are perfect, but synthetic fixtures and a missing judge identity
  // can never establish release-blocking calibration.
  assert.equal(report.metrics.falsePassRate, 0);
  assert.equal(report.metrics.precision, 1);
  assert.equal(report.metrics.recall, 1);
  assert.equal(report.metrics.inconclusiveRate, 0);
  assert.equal(report.totals.falsePass, 0);
  assert.equal(report.totals.falseFail, 0);
  assert.equal(report.synthetic, true);
  assert.ok(report.gate.reasons.includes('synthetic-calibration-set'));
  assert.ok(report.gate.reasons.includes('missing-verdict-binding'));
  assert.equal(report.gate.result, 'failed');
  assert.equal(report.advisoryOnly, true);
});

test('a fully bound non-synthetic held-out evaluation can pass the release gate', () => {
  const realSet: CalibrationSet = { ...heldOut, synthetic: false };
  const verdictBinding = computeJudgeBinding({
    set: realSet,
    rubric,
    model: 'gpt-5.6-sol',
    parameters: { reasoningEffort: 'high' },
  });
  const report = runJudgeMetaEvaluation(realSet, perfectVerdicts(realSet), defaultMetaEvalPolicy, {
    rubric,
    verdictBinding,
  });
  validateReport(report);
  assert.deepEqual(report.gate.reasons, []);
  assert.equal(report.gate.result, 'passed');
  assert.equal(report.advisoryOnly, false);
  assert.equal(report.synthetic, false);
  assert.deepEqual(report.verdictBinding, verdictBinding);
  assert.deepEqual(report.binding, verdictBinding);
  assert.equal(report.binding?.model, 'gpt-5.6-sol');
  assert.match(report.binding?.implementationSha256 ?? '', /^[a-f0-9]{64}$/u);
  assert.match(report.binding?.promptSha256 ?? '', /^[a-f0-9]{64}$/u);
  assert.match(report.binding?.rubricSha256 ?? '', /^[a-f0-9]{64}$/u);
  assert.match(report.binding?.evidenceSchemaSha256 ?? '', /^[a-f0-9]{64}$/u);
  assert.match(report.binding?.calibrationSetSha256 ?? '', /^[a-f0-9]{64}$/u);
});

test('judge identity drift keeps the judge advisory-only even with perfect verdicts', () => {
  const realSet: CalibrationSet = { ...heldOut, synthetic: false };
  const current = computeJudgeBinding({ set: realSet, rubric, model: 'gpt-5.6-sol' });
  const drifted = { ...current, implementationSha256: 'f'.repeat(64) };
  const report = runJudgeMetaEvaluation(realSet, perfectVerdicts(realSet), defaultMetaEvalPolicy, {
    rubric,
    verdictBinding: drifted,
  });
  validateReport(report);
  assert.ok(report.gate.reasons.includes('judge-binding-drift:implementationSha256'));
  assert.equal(report.gate.result, 'failed');
  assert.equal(report.advisoryOnly, true);
  const promptDrift = runJudgeMetaEvaluation(
    realSet,
    perfectVerdicts(realSet),
    defaultMetaEvalPolicy,
    {
      rubric,
      verdictBinding: { ...current, promptSha256: 'e'.repeat(64) },
    },
  );
  assert.ok(promptDrift.gate.reasons.includes('judge-binding-drift:promptSha256'));
  const setDrift = runJudgeMetaEvaluation(
    realSet,
    perfectVerdicts(realSet),
    defaultMetaEvalPolicy,
    {
      rubric,
      verdictBinding: { ...current, calibrationSetSha256: 'd'.repeat(64) },
    },
  );
  assert.ok(setDrift.gate.reasons.includes('judge-binding-drift:calibrationSetSha256'));
  const evidenceSchemaDrift = runJudgeMetaEvaluation(
    realSet,
    perfectVerdicts(realSet),
    defaultMetaEvalPolicy,
    { rubric, verdictBinding: { ...current, evidenceSchemaSha256: 'c'.repeat(64) } },
  );
  assert.ok(evidenceSchemaDrift.gate.reasons.includes('judge-binding-drift:evidenceSchemaSha256'));
  const rubricDrift = runJudgeMetaEvaluation(
    realSet,
    perfectVerdicts(realSet),
    defaultMetaEvalPolicy,
    { rubric, verdictBinding: { ...current, rubricSha256: 'b'.repeat(64) } },
  );
  assert.ok(rubricDrift.gate.reasons.includes('judge-binding-drift:rubricSha256'));
});

test('judge implementation binding covers the set producer, CLI, and OpenCode execution path', () => {
  const source = readFileSync(
    fileURLToPath(new URL('../judge-binding.ts', import.meta.url)),
    'utf8',
  );
  for (const path of [
    'src/judges/judge-set-run.ts',
    'src/cli/judge-run.ts',
    'src/adapters/opencode/scenario/opencode-judge.ts',
    'src/adapters/opencode/opencode-transport.ts',
  ]) {
    assert.ok(source.includes(`'${path}'`), `missing implementation binding: ${path}`);
  }
});

test('missing or mismatched rubric evidence fails closed', () => {
  const realSet: CalibrationSet = { ...heldOut, synthetic: false };
  const verdictBinding = computeJudgeBinding({ set: realSet, rubric, model: 'gpt-5.6-sol' });
  const noRubric = runJudgeMetaEvaluation(
    realSet,
    perfectVerdicts(realSet),
    defaultMetaEvalPolicy,
    {
      verdictBinding,
    },
  );
  assert.ok(noRubric.gate.reasons.includes('missing-judge-rubric'));
  assert.equal(noRubric.binding, null);
  assert.equal(noRubric.advisoryOnly, true);
  const wrongRubric = runJudgeMetaEvaluation(
    realSet,
    perfectVerdicts(realSet),
    defaultMetaEvalPolicy,
    { rubric: { ...rubric, rubricId: 'another-rubric' }, verdictBinding },
  );
  assert.ok(wrongRubric.gate.reasons.includes('rubric-binding-mismatch'));
  assert.equal(wrongRubric.advisoryOnly, true);
});
