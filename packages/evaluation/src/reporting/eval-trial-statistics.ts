import type { HostEvalScenarioResult } from '../planning/eval-runner.js';

/** One canonical suite cell outcome; only passed/behavior-failed carry behavior evidence. */
export type TrialOutcome = HostEvalScenarioResult['outcome'];

const KNOWN_OUTCOMES: ReadonlySet<TrialOutcome> = new Set([
  'passed',
  'behavior-failed',
  'evaluator-failed',
  'evaluator-inconclusive',
  'infra-inconclusive',
  'infra-blocked',
]);

/** Two-sided 95% normal quantile used by the Wilson score interval. */
const WILSON_Z_95 = 1.959963984540054;

export type WilsonInterval = { lower: number; upper: number };

function requireCount(label: string, value: number): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${label} must be a non-negative integer`);
  }
}

/** Evaluator and infrastructure outcomes never enter trial metric denominators. */
export function isConclusiveTrialOutcome(outcome: TrialOutcome): boolean {
  return outcome === 'passed' || outcome === 'behavior-failed';
}

/** Wilson score 95% interval for a rate observed over a possibly fractional effective sample. */
function wilsonInterval(rate: number, sample: number): WilsonInterval {
  const z = WILSON_Z_95;
  const denominator = 1 + (z * z) / sample;
  const center = (rate + (z * z) / (2 * sample)) / denominator;
  const spread =
    (z * Math.sqrt((rate * (1 - rate)) / sample + (z * z) / (4 * sample * sample))) / denominator;
  return { lower: Math.max(0, center - spread), upper: Math.min(1, center + spread) };
}

/** Wilson score 95% interval over conclusive trials; null without conclusive evidence. */
export function wilson95Interval(passed: number, conclusive: number): WilsonInterval | null {
  requireCount('Wilson passed count', passed);
  requireCount('Wilson conclusive count', conclusive);
  if (passed > conclusive) throw new Error('Wilson passed count must be between 0 and conclusive');
  if (conclusive === 0) return null;
  return wilsonInterval(passed / conclusive, conclusive);
}

/**
 * Wilson 95% interval for a family whose trials cluster by case. Repeated trials of one case are
 * correlated, so a cluster-robust variance (with the C/(C-1) small-sample factor) sets the design
 * effect, clamped to [1, conclusive/cases]: never narrower than the per-trial interval and never
 * wider than one observation per case. Without an estimable variance (one case, or a pass rate
 * of 0 or 1) the conservative one-observation-per-case bound applies.
 */
export function clusterWilson95Interval(
  cases: ReadonlyArray<{ passed: number; conclusive: number }>,
): WilsonInterval | null {
  for (const cell of cases) {
    requireCount('Cluster passed count', cell.passed);
    requireCount('Cluster conclusive count', cell.conclusive);
    if (cell.passed > cell.conclusive) {
      throw new Error('Cluster passed count must be between 0 and conclusive');
    }
  }
  const clusters = cases.filter((cell) => cell.conclusive > 0);
  const conclusive = clusters.reduce((total, cell) => total + cell.conclusive, 0);
  if (conclusive === 0) return null;
  const rate = clusters.reduce((total, cell) => total + cell.passed, 0) / conclusive;
  const maximumDesignEffect = conclusive / clusters.length;
  const trialVariance = (rate * (1 - rate)) / conclusive;
  let designEffect = maximumDesignEffect;
  if (clusters.length > 1 && trialVariance > 0) {
    const residuals = clusters.reduce(
      (total, cell) => total + (cell.passed - cell.conclusive * rate) ** 2,
      0,
    );
    const clusterVariance =
      ((clusters.length / (clusters.length - 1)) * residuals) / (conclusive * conclusive);
    designEffect = Math.min(maximumDesignEffect, Math.max(1, clusterVariance / trialVariance));
  }
  return wilsonInterval(rate, conclusive / designEffect);
}

/**
 * Unbiased pass^k estimator C(passed,k)/C(conclusive,k), evaluated as a stable
 * product ratio. Returns null when fewer than k conclusive trials exist.
 */
export function passPowerEstimate(passed: number, conclusive: number, k: number): number | null {
  requireCount('pass^k passed count', passed);
  requireCount('pass^k conclusive count', conclusive);
  if (!Number.isSafeInteger(k) || k < 1) throw new Error('pass^k k must be a positive integer');
  if (passed > conclusive) throw new Error('pass^k passed count must be between 0 and conclusive');
  if (conclusive < k) return null;
  let estimate = 1;
  for (let index = 0; index < k; index += 1) {
    estimate *= (passed - index) / (conclusive - index);
  }
  return estimate;
}

export type TrialCaseObservation = {
  trial: number;
  scenarioId: string;
  family: string;
  outcome: TrialOutcome;
};

type TrialCaseStatistics = {
  scenarioId: string;
  family: string;
  passed: number;
  conclusive: number;
  passRate: number | null;
  /** True only when every configured trial produced a passed cell. */
  allTrialsPassed: boolean;
  passPower: number | null;
};

type TrialFamilyStatistics = {
  family: string;
  passed: number;
  conclusive: number;
  passRate: number | null;
  /** Treats every conclusive (trial, case) cell as independent; optimistic for repeated trials. */
  wilson95: WilsonInterval | null;
  /** Cases with at least one conclusive trial. */
  clusters: number;
  clusterWilson95: WilsonInterval | null;
};

export type TrialStatistics = {
  trials: number;
  cases: TrialCaseStatistics[];
  families: TrialFamilyStatistics[];
};

type CellCount = { passed: number; conclusive: number };

function accumulate(cells: Map<string, CellCount>, key: string, outcome: TrialOutcome): void {
  const cell = cells.get(key) ?? { passed: 0, conclusive: 0 };
  if (outcome === 'passed') cell.passed += 1;
  if (isConclusiveTrialOutcome(outcome)) cell.conclusive += 1;
  cells.set(key, cell);
}

function rate(cell: CellCount): number | null {
  return cell.conclusive > 0 ? cell.passed / cell.conclusive : null;
}

/**
 * Advisory repeated-trial aggregation. Fail closed: duplicate (trial, case)
 * observations, out-of-range trial indexes, and unknown outcomes are rejected
 * instead of silently skewing the metric denominators.
 */
export function aggregateTrialStatistics(input: {
  trials: number;
  observations: TrialCaseObservation[];
}): TrialStatistics {
  const { trials, observations } = input;
  if (!Number.isSafeInteger(trials) || trials < 1) {
    throw new Error('Trial statistics trials must be a positive integer');
  }
  if (observations.length === 0) {
    throw new Error('Trial statistics require at least one observation');
  }
  const seen = new Set<string>();
  const caseCells = new Map<string, CellCount & { family: string }>();
  const familyCells = new Map<string, CellCount>();
  for (const observation of observations) {
    if (
      !Number.isSafeInteger(observation.trial) ||
      observation.trial < 1 ||
      observation.trial > trials
    ) {
      throw new Error(`Trial case observation trial index must be between 1 and ${trials}`);
    }
    if (!observation.scenarioId) {
      throw new Error('Trial case observation scenarioId must be non-empty');
    }
    if (!observation.family) throw new Error('Trial case observation family must be non-empty');
    if (!KNOWN_OUTCOMES.has(observation.outcome)) {
      throw new Error(`Unknown trial case outcome: ${observation.outcome}`);
    }
    const key = `${observation.trial}\0${observation.scenarioId}`;
    if (seen.has(key)) {
      throw new Error(
        `Duplicate trial case observation: ${observation.scenarioId} (trial ${observation.trial})`,
      );
    }
    seen.add(key);
    const cell = caseCells.get(observation.scenarioId) ?? {
      family: observation.family,
      passed: 0,
      conclusive: 0,
    };
    if (cell.family !== observation.family) {
      throw new Error(`Trial case family drift: ${observation.scenarioId}`);
    }
    if (observation.outcome === 'passed') cell.passed += 1;
    if (isConclusiveTrialOutcome(observation.outcome)) cell.conclusive += 1;
    caseCells.set(observation.scenarioId, cell);
    accumulate(familyCells, observation.family, observation.outcome);
  }
  const cases = [...caseCells.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([scenarioId, cell]) => ({
      scenarioId,
      family: cell.family,
      passed: cell.passed,
      conclusive: cell.conclusive,
      passRate: rate(cell),
      allTrialsPassed: cell.passed === trials,
      passPower: passPowerEstimate(cell.passed, cell.conclusive, trials),
    }));
  const families = [...familyCells.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([family, cell]) => {
      const familyCases = [...caseCells.values()].filter((entry) => entry.family === family);
      return {
        family,
        passed: cell.passed,
        conclusive: cell.conclusive,
        passRate: rate(cell),
        wilson95: wilson95Interval(cell.passed, cell.conclusive),
        clusters: familyCases.filter((entry) => entry.conclusive > 0).length,
        clusterWilson95: clusterWilson95Interval(familyCases),
      };
    });
  return { trials, cases, families };
}
