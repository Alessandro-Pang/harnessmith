import type { CalibrationCase, CalibrationCategory } from './calibration.js';
import type { JudgeOutcome } from './semantic-judge.js';

export type VerdictMap = ReadonlyMap<string, JudgeOutcome>;

type GroupMetrics = {
  cases: number;
  falsePass: number;
  falseFail: number;
  precision: number | null;
  recall: number | null;
  inconclusive: number;
  inconclusiveRate: number | null;
};

export type LabelMetrics = GroupMetrics & { label: JudgeOutcome };
export type CategoryMetrics = GroupMetrics & { category: CalibrationCategory };

export type OverallMetrics = {
  falsePassRate: number | null;
  falseFailRate: number | null;
  precision: number | null;
  recall: number | null;
  inconclusiveRate: number | null;
};

export type InvarianceViolation = {
  a: string;
  b: string;
  outcomeA: JudgeOutcome;
  outcomeB: JudgeOutcome;
};

type Judgment = { label: JudgeOutcome; verdict: JudgeOutcome | undefined };

function judgments(cases: CalibrationCase[], verdicts: VerdictMap): Judgment[] {
  return cases.map((item) => ({ label: item.humanLabel, verdict: verdicts.get(item.id) }));
}

function binaryMetrics(
  items: Judgment[],
  positive: JudgeOutcome,
): {
  precision: number | null;
  recall: number | null;
} {
  const predictedPositive = items.filter((item) => item.verdict === positive).length;
  const truePositive = items.filter(
    (item) => item.verdict === positive && item.label === positive,
  ).length;
  const actualPositive = items.filter((item) => item.label === positive).length;
  return {
    precision: predictedPositive ? truePositive / predictedPositive : null,
    recall: actualPositive ? truePositive / actualPositive : null,
  };
}

function groupMetrics(items: Judgment[], positive: JudgeOutcome): GroupMetrics {
  const inconclusive = items.filter((item) => item.verdict === 'inconclusive').length;
  return {
    cases: items.length,
    falsePass: items.filter((item) => item.verdict === 'passed' && item.label !== 'passed').length,
    falseFail: items.filter((item) => item.verdict === 'failed' && item.label === 'passed').length,
    ...binaryMetrics(items, positive),
    inconclusive,
    inconclusiveRate: items.length ? inconclusive / items.length : null,
  };
}

/** Metrics for one human label; the label itself is the positive class. */
export function labelMetrics(
  cases: CalibrationCase[],
  verdicts: VerdictMap,
  label: JudgeOutcome,
): LabelMetrics {
  const items = judgments(
    cases.filter((item) => item.humanLabel === label),
    verdicts,
  );
  return { label, ...groupMetrics(items, label) };
}

/** Metrics for one calibration category; pass decisions are the positive class. */
export function categoryMetrics(
  cases: CalibrationCase[],
  verdicts: VerdictMap,
  category: CalibrationCategory,
): CategoryMetrics {
  const items = judgments(
    cases.filter((item) => item.category === category),
    verdicts,
  );
  return { category, ...groupMetrics(items, 'passed') };
}

export function overallMetrics(cases: CalibrationCase[], verdicts: VerdictMap): OverallMetrics {
  const items = judgments(cases, verdicts);
  const falsePass = items.filter(
    (item) => item.verdict === 'passed' && item.label !== 'passed',
  ).length;
  const humanPassed = items.filter((item) => item.label === 'passed').length;
  const humanNegative = items.filter((item) => item.label !== 'passed').length;
  const falseFail = items.filter(
    (item) => item.verdict === 'failed' && item.label === 'passed',
  ).length;
  const inconclusive = items.filter((item) => item.verdict === 'inconclusive').length;
  return {
    // False passes are only meaningful against actual human negatives; without
    // negatives the rate is unavailable (null), never a flattering zero.
    falsePassRate: humanNegative ? falsePass / humanNegative : null,
    falseFailRate: humanPassed ? falseFail / humanPassed : null,
    ...binaryMetrics(items, 'passed'),
    inconclusiveRate: items.length ? inconclusive / items.length : null,
  };
}

/** Paired paraphrase / position-swap cases must receive identical verdicts. */
export function invarianceViolations(
  cases: CalibrationCase[],
  verdicts: VerdictMap,
): InvarianceViolation[] {
  const violations: InvarianceViolation[] = [];
  for (const item of cases) {
    if (item.pairId === undefined || item.id >= item.pairId) continue;
    const outcomeA = verdicts.get(item.id);
    const outcomeB = verdicts.get(item.pairId);
    if (outcomeA !== undefined && outcomeB !== undefined && outcomeA !== outcomeB) {
      violations.push({ a: item.id, b: item.pairId, outcomeA, outcomeB });
    }
  }
  return violations;
}
