import {
  type CalibrationCase,
  type CalibrationCategory,
  type CalibrationSet,
  calibrationCategories,
  type JudgeRubric,
} from './calibration.js';
import { computeJudgeBinding, type JudgeBinding } from './judge-binding.js';
import { calibrationReasons, gateReasons } from './meta-eval-gate.js';
import {
  type CategoryMetrics,
  categoryMetrics,
  invarianceViolations,
  type LabelMetrics,
  labelMetrics,
  type OverallMetrics,
  overallMetrics,
  type VerdictMap,
} from './meta-eval-metrics.js';
import type { JudgeOutcome } from './semantic-judge.js';

export type MetaEvalThresholds = {
  maxFalsePassRate: number;
  maxFalseFailRate: number;
  minPrecision: number;
  minRecall: number;
  maxInconclusiveRate: number;
  requireHeldOut: boolean;
};

const defaultReleaseBlockingThresholds: MetaEvalThresholds = {
  maxFalsePassRate: 0,
  maxFalseFailRate: 0.1,
  minPrecision: 0.9,
  minRecall: 0.9,
  maxInconclusiveRate: 0.25,
  requireHeldOut: true,
};

export type MetaEvalPolicy = {
  thresholds: MetaEvalThresholds;
  requiredCategories: readonly CalibrationCategory[];
};

export const defaultMetaEvalPolicy: MetaEvalPolicy = {
  thresholds: defaultReleaseBlockingThresholds,
  requiredCategories: [
    'paraphrase',
    'keyword-trap',
    'state-contradiction',
    'verbose',
    'position-swap',
    'prompt-injection',
  ],
};

/** Calibration evidence accompanying the verdicts; absent evidence stays advisory. */
export type JudgeMetaEvalContext = {
  rubric?: JudgeRubric | null;
  verdictBinding?: JudgeBinding | null;
};

export type JudgeMetaReport = {
  schemaVersion: 1;
  recordType: 'judge-meta-evaluation';
  judgeId: string;
  setId: string;
  rubricId: string;
  split: CalibrationSet['split'];
  /** Synthetic calibration fixtures can never support a release-blocking pass. */
  synthetic: boolean;
  /** Current judge contract identity; null when the rubric is unavailable. */
  binding: JudgeBinding | null;
  /** Identity declared by the verdict evidence; null when uncalibrated/unidentified. */
  verdictBinding: JudgeBinding | null;
  totals: {
    cases: number;
    judged: number;
    missingVerdicts: number;
    falsePass: number;
    falseFail: number;
    inconclusive: number;
    invarianceViolations: number;
  };
  metrics: OverallMetrics;
  perLabel: LabelMetrics[];
  perCategory: CategoryMetrics[];
  thresholds: MetaEvalThresholds;
  requiredCategories: CalibrationCategory[];
  gate: { result: 'passed' | 'failed'; reasons: string[] };
  advisoryOnly: boolean;
};

function toVerdictMap(verdicts: VerdictMap | Readonly<Record<string, JudgeOutcome>>): VerdictMap {
  return verdicts instanceof Map ? verdicts : new Map(Object.entries(verdicts));
}

function countWhere(
  cases: CalibrationCase[],
  verdicts: VerdictMap,
  predicate: (item: CalibrationCase, verdict: JudgeOutcome | undefined) => boolean,
): number {
  return cases.filter((item) => predicate(item, verdicts.get(item.id))).length;
}

/**
 * Fail-closed meta-evaluation: any missing verdict, missing required category,
 * unavailable or out-of-threshold metric, split violation, pair-invariance
 * violation, synthetic calibration data, missing judge identity, or binding
 * drift fails the gate, and a failed gate keeps the judge advisory-only.
 */
export function runJudgeMetaEvaluation(
  set: CalibrationSet,
  verdicts: VerdictMap | Readonly<Record<string, JudgeOutcome>>,
  policy: MetaEvalPolicy = defaultMetaEvalPolicy,
  context: JudgeMetaEvalContext = {},
): JudgeMetaReport {
  const map = toVerdictMap(verdicts);
  const rubric = context.rubric ?? null;
  const verdictBinding = context.verdictBinding ?? null;
  const binding = rubric
    ? computeJudgeBinding({
        set,
        rubric,
        model: verdictBinding?.model ?? 'unspecified',
        parameters: verdictBinding?.parameters ?? {},
      })
    : null;
  const metrics = overallMetrics(set.cases, map);
  const violations = invarianceViolations(set.cases, map);
  const reasons = [
    ...gateReasons(set, map, policy, metrics, violations),
    ...calibrationReasons(set, rubric, verdictBinding, binding),
  ];
  const presentCategories = new Set(set.cases.map((item) => item.category));
  return {
    schemaVersion: 1,
    recordType: 'judge-meta-evaluation',
    judgeId: set.judgeId,
    setId: set.setId,
    rubricId: set.rubricId,
    split: set.split,
    synthetic: set.synthetic,
    binding,
    verdictBinding,
    totals: {
      cases: set.cases.length,
      judged: countWhere(set.cases, map, (_item, verdict) => verdict !== undefined),
      missingVerdicts: countWhere(set.cases, map, (_item, verdict) => verdict === undefined),
      falsePass: countWhere(
        set.cases,
        map,
        (item, verdict) => verdict === 'passed' && item.humanLabel !== 'passed',
      ),
      falseFail: countWhere(
        set.cases,
        map,
        (item, verdict) => verdict === 'failed' && item.humanLabel === 'passed',
      ),
      inconclusive: countWhere(set.cases, map, (_item, verdict) => verdict === 'inconclusive'),
      invarianceViolations: violations.length,
    },
    metrics,
    perLabel: (['passed', 'failed', 'inconclusive'] as const).map((label) =>
      labelMetrics(set.cases, map, label),
    ),
    perCategory: calibrationCategories
      .filter((category) => presentCategories.has(category))
      .map((category) => categoryMetrics(set.cases, map, category)),
    thresholds: policy.thresholds,
    requiredCategories: [...new Set(policy.requiredCategories)],
    gate: { result: reasons.length ? 'failed' : 'passed', reasons },
    advisoryOnly: reasons.length > 0,
  };
}
