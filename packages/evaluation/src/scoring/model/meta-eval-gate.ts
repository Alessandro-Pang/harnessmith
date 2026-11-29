import { type CalibrationSet, type JudgeRubric, verifyRubricBinding } from './calibration.js';
import { type JudgeBinding, judgeBindingDrift } from './judge-binding.js';
import type { MetaEvalPolicy, MetaEvalThresholds } from './meta-eval.js';
import type { InvarianceViolation, OverallMetrics, VerdictMap } from './meta-eval-metrics.js';

function thresholdReasons(metrics: OverallMetrics, thresholds: MetaEvalThresholds): string[] {
  const reasons: string[] = [];
  const checks: Array<{
    name: string;
    value: number | null;
    limit: number;
    direction: 'max' | 'min';
  }> = [
    {
      name: 'false-pass-rate',
      value: metrics.falsePassRate,
      limit: thresholds.maxFalsePassRate,
      direction: 'max',
    },
    {
      name: 'false-fail-rate',
      value: metrics.falseFailRate,
      limit: thresholds.maxFalseFailRate,
      direction: 'max',
    },
    {
      name: 'precision',
      value: metrics.precision,
      limit: thresholds.minPrecision,
      direction: 'min',
    },
    { name: 'recall', value: metrics.recall, limit: thresholds.minRecall, direction: 'min' },
    {
      name: 'inconclusive-rate',
      value: metrics.inconclusiveRate,
      limit: thresholds.maxInconclusiveRate,
      direction: 'max',
    },
  ];
  for (const check of checks) {
    if (check.value === null) {
      reasons.push(`${check.name}-unavailable`);
    } else if (check.direction === 'max' ? check.value > check.limit : check.value < check.limit) {
      reasons.push(`${check.name}-${check.direction === 'max' ? 'exceeded' : 'below-minimum'}`);
    }
  }
  return reasons;
}

export function gateReasons(
  set: CalibrationSet,
  verdicts: VerdictMap,
  policy: MetaEvalPolicy,
  metrics: OverallMetrics,
  violations: InvarianceViolation[],
): string[] {
  const reasons: string[] = [];
  if (set.cases.length === 0) reasons.push('empty-calibration-set');
  for (const item of set.cases) {
    if (!verdicts.has(item.id)) reasons.push(`missing-verdict:${item.id}`);
  }
  if (policy.thresholds.requireHeldOut && set.split !== 'held-out')
    reasons.push('held-out-required');
  const present = new Set(set.cases.map((item) => item.category));
  for (const category of policy.requiredCategories) {
    if (!present.has(category)) reasons.push(`missing-category:${category}`);
  }
  reasons.push(...thresholdReasons(metrics, policy.thresholds));
  for (const violation of violations) {
    reasons.push(`pair-invariance:${violation.a}/${violation.b}`);
  }
  return reasons;
}

/**
 * Release-blocking calibration requires real (non-synthetic) human labels, a
 * bound rubric, a verdict-declared judge identity, and zero drift between that
 * identity and the current judge contract. Anything else stays advisory-only.
 */
export function calibrationReasons(
  set: CalibrationSet,
  rubric: JudgeRubric | null,
  verdictBinding: JudgeBinding | null,
  binding: JudgeBinding | null,
): string[] {
  const reasons: string[] = [];
  if (set.synthetic) reasons.push('synthetic-calibration-set');
  if (!rubric) reasons.push('missing-judge-rubric');
  else if (verifyRubricBinding(set, rubric).length > 0) reasons.push('rubric-binding-mismatch');
  if (!verdictBinding) reasons.push('missing-verdict-binding');
  else if (binding) reasons.push(...judgeBindingDrift(binding, verdictBinding));
  return reasons;
}
