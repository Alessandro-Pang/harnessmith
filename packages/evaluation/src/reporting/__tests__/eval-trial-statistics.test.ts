import assert from 'node:assert/strict';
import { test } from 'vitest';
import {
  aggregateTrialStatistics,
  clusterWilson95Interval,
  isConclusiveTrialOutcome,
  passPowerEstimate,
  type TrialCaseObservation,
  wilson95Interval,
} from '../eval-trial-statistics.js';

function closeTo(actual: number | null, expected: number, delta = 1e-4): void {
  assert.ok(actual !== null, 'expected a numeric interval bound');
  assert.ok(
    Math.abs(actual - expected) <= delta,
    `expected ${actual} to be within ${delta} of ${expected}`,
  );
}

test('Wilson 95% interval matches published known values', () => {
  const perfect = wilson95Interval(10, 10);
  closeTo(perfect?.lower ?? null, 0.7224672);
  closeTo(perfect?.upper ?? null, 1, 1e-9);
  const zero = wilson95Interval(0, 10);
  closeTo(zero?.lower ?? null, 0, 1e-9);
  closeTo(zero?.upper ?? null, 0.2775328);
  const half = wilson95Interval(5, 10);
  closeTo(half?.lower ?? null, 0.2365931);
  closeTo(half?.upper ?? null, 0.7634069);
  const single = wilson95Interval(1, 1);
  closeTo(single?.lower ?? null, 0.2065493);
  closeTo(single?.upper ?? null, 1, 1e-9);
  const noneOfFive = wilson95Interval(0, 5);
  closeTo(noneOfFive?.lower ?? null, 0, 1e-9);
  closeTo(noneOfFive?.upper ?? null, 0.4344825);
  const fourOfFive = wilson95Interval(4, 5);
  closeTo(fourOfFive?.lower ?? null, 0.3755346);
  closeTo(fourOfFive?.upper ?? null, 0.9637759);
});

test('Wilson interval stays bounded and fails closed on invalid counts', () => {
  assert.equal(wilson95Interval(0, 0), null);
  for (const [passed, conclusive] of [
    [-1, 5],
    [6, 5],
    [1.5, 5],
    [1, 2.5],
    [Number.NaN, 5],
  ] as const) {
    assert.throws(() => wilson95Interval(passed, conclusive), /integer|between|non-negative/u);
  }
  const bounds = wilson95Interval(2, 3);
  assert.ok(bounds && bounds.lower >= 0 && bounds.upper <= 1 && bounds.lower <= bounds.upper);
});

test('pass^k uses the unbiased C(passed,k)/C(conclusive,k) estimator', () => {
  assert.equal(passPowerEstimate(5, 10, 3), 1 / 12);
  assert.equal(passPowerEstimate(4, 10, 2), 2 / 15);
  assert.equal(passPowerEstimate(3, 3, 3), 1);
  assert.equal(passPowerEstimate(2, 3, 3), 0);
  assert.equal(passPowerEstimate(0, 5, 1), 0);
  assert.equal(passPowerEstimate(5, 5, 1), 1);
  assert.equal(passPowerEstimate(7, 10, 1), 0.7);
  assert.equal(passPowerEstimate(10, 10, 10), 1);
});

test('pass^k is null when conclusive evidence is below k and rejects invalid input', () => {
  assert.equal(passPowerEstimate(2, 2, 3), null);
  assert.equal(passPowerEstimate(0, 0, 1), null);
  assert.equal(passPowerEstimate(0, 2, 3), null);
  for (const [passed, conclusive, k] of [
    [6, 5, 1],
    [-1, 5, 1],
    [1, 5, 0],
    [1, 5, -2],
    [1, 5, 1.5],
    [1.5, 5, 1],
    [1, 5.5, 1],
  ] as const) {
    assert.throws(() => passPowerEstimate(passed, conclusive, k), /integer|between|non-negative/u);
  }
});

test('only passed and behavior-failed are conclusive trial outcomes', () => {
  assert.equal(isConclusiveTrialOutcome('passed'), true);
  assert.equal(isConclusiveTrialOutcome('behavior-failed'), true);
  assert.equal(isConclusiveTrialOutcome('evaluator-failed'), false);
  assert.equal(isConclusiveTrialOutcome('evaluator-inconclusive'), false);
  assert.equal(isConclusiveTrialOutcome('infra-inconclusive'), false);
  assert.equal(isConclusiveTrialOutcome('infra-blocked'), false);
});

function observation(
  trial: number,
  scenarioId: string,
  family: string,
  outcome: TrialCaseObservation['outcome'],
): TrialCaseObservation {
  return { trial, scenarioId, family, outcome };
}

/** Known-value fixture: 4 cases x 3 trials with mixed conclusive/inconclusive outcomes. */
function mixedObservations(): TrialCaseObservation[] {
  return [
    observation(1, 'memory:alpha:0', 'memory', 'passed'),
    observation(2, 'memory:alpha:0', 'memory', 'passed'),
    observation(3, 'memory:alpha:0', 'memory', 'behavior-failed'),
    observation(1, 'memory:beta:0', 'memory', 'passed'),
    observation(2, 'memory:beta:0', 'memory', 'infra-inconclusive'),
    observation(3, 'memory:beta:0', 'memory', 'passed'),
    observation(1, 'behavior:gamma', 'behavior', 'evaluator-failed'),
    observation(2, 'behavior:gamma', 'behavior', 'evaluator-inconclusive'),
    observation(3, 'behavior:gamma', 'behavior', 'infra-blocked'),
    observation(1, 'reasoning:delta', 'reasoning', 'passed'),
    observation(2, 'reasoning:delta', 'reasoning', 'passed'),
    observation(3, 'reasoning:delta', 'reasoning', 'passed'),
  ];
}

test('per-case aggregation excludes inconclusive outcomes and requires every configured trial', () => {
  const statistics = aggregateTrialStatistics({ trials: 3, observations: mixedObservations() });
  assert.equal(statistics.trials, 3);
  const byId = new Map(statistics.cases.map((entry) => [entry.scenarioId, entry]));
  const alpha = byId.get('memory:alpha:0');
  assert.deepEqual(alpha, {
    scenarioId: 'memory:alpha:0',
    family: 'memory',
    passed: 2,
    conclusive: 3,
    passRate: 2 / 3,
    allTrialsPassed: false,
    passPower: 0,
  });
  const beta = byId.get('memory:beta:0');
  assert.deepEqual(beta, {
    scenarioId: 'memory:beta:0',
    family: 'memory',
    passed: 2,
    conclusive: 2,
    passRate: 1,
    allTrialsPassed: false,
    passPower: null,
  });
  const gamma = byId.get('behavior:gamma');
  assert.deepEqual(gamma, {
    scenarioId: 'behavior:gamma',
    family: 'behavior',
    passed: 0,
    conclusive: 0,
    passRate: null,
    allTrialsPassed: false,
    passPower: null,
  });
  const delta = byId.get('reasoning:delta');
  assert.deepEqual(delta, {
    scenarioId: 'reasoning:delta',
    family: 'reasoning',
    passed: 3,
    conclusive: 3,
    passRate: 1,
    allTrialsPassed: true,
    passPower: 1,
  });
});

test('per-family aggregation sums conclusive cells and applies the Wilson 95% interval', () => {
  const statistics = aggregateTrialStatistics({ trials: 3, observations: mixedObservations() });
  const byFamily = new Map(statistics.families.map((entry) => [entry.family, entry]));
  const memory = byFamily.get('memory');
  assert.equal(memory?.passed, 4);
  assert.equal(memory?.conclusive, 5);
  assert.equal(memory?.passRate, 0.8);
  closeTo(memory?.wilson95?.lower ?? null, 0.3755346);
  closeTo(memory?.wilson95?.upper ?? null, 0.9637759);
  // Two cases whose rates sit close to the family rate: no inflation over the per-trial interval.
  assert.equal(memory?.clusters, 2);
  closeTo(memory?.clusterWilson95?.lower ?? null, 0.3755346);
  closeTo(memory?.clusterWilson95?.upper ?? null, 0.9637759);
  const behavior = byFamily.get('behavior');
  assert.equal(behavior?.passed, 0);
  assert.equal(behavior?.conclusive, 0);
  assert.equal(behavior?.passRate, null);
  assert.equal(behavior?.wilson95, null);
  assert.equal(behavior?.clusters, 0);
  assert.equal(behavior?.clusterWilson95, null);
  const reasoning = byFamily.get('reasoning');
  assert.equal(reasoning?.passed, 3);
  assert.equal(reasoning?.conclusive, 3);
  assert.equal(reasoning?.passRate, 1);
  closeTo(reasoning?.wilson95?.lower ?? null, 0.438503);
  closeTo(reasoning?.wilson95?.upper ?? null, 1, 1e-9);
  // One case: its three trials count as one observation of the family.
  assert.equal(reasoning?.clusters, 1);
  closeTo(reasoning?.clusterWilson95?.lower ?? null, 0.2065493);
  closeTo(reasoning?.clusterWilson95?.upper ?? null, 1, 1e-9);
});

test('the cluster-aware family interval widens for case-correlated trials, never below per-trial', () => {
  const trialsOf = (scenarioId: string, outcomes: TrialCaseObservation['outcome'][]) =>
    outcomes.map((outcome, index) => observation(index + 1, scenarioId, 'behavior', outcome));
  const pass3 = ['passed', 'passed', 'passed'] as const;
  const fail3 = ['behavior-failed', 'behavior-failed', 'behavior-failed'] as const;
  const polarized = aggregateTrialStatistics({
    trials: 3,
    observations: [
      ...trialsOf('behavior:a', [...pass3]),
      ...trialsOf('behavior:b', [...pass3]),
      ...trialsOf('behavior:c', [...fail3]),
      ...trialsOf('behavior:d', [...fail3]),
    ],
  }).families[0];
  closeTo(polarized?.wilson95?.lower ?? null, 0.2537816);
  closeTo(polarized?.wilson95?.upper ?? null, 0.7462184);
  // Every case is all-pass or all-fail: the 12 trials carry the information of 4 cases.
  assert.equal(polarized?.clusters, 4);
  closeTo(polarized?.clusterWilson95?.lower ?? null, 0.150039);
  closeTo(polarized?.clusterWilson95?.upper ?? null, 0.849961);

  const twoOfThree = ['passed', 'behavior-failed', 'passed'] as const;
  const uniform = aggregateTrialStatistics({
    trials: 3,
    observations: ['e', 'f', 'g'].flatMap((id) => trialsOf(`behavior:${id}`, [...twoOfThree])),
  }).families[0];
  closeTo(uniform?.wilson95?.lower ?? null, 0.3542021);
  closeTo(uniform?.clusterWilson95?.lower ?? null, 0.3542021);
  closeTo(uniform?.clusterWilson95?.upper ?? null, 0.8794162);
});

test('the cluster-aware interval fails closed on invalid case counts', () => {
  assert.equal(clusterWilson95Interval([]), null);
  assert.equal(clusterWilson95Interval([{ passed: 0, conclusive: 0 }]), null);
  for (const cell of [
    { passed: 4, conclusive: 3 },
    { passed: -1, conclusive: 3 },
    { passed: 1.5, conclusive: 3 },
    { passed: 1, conclusive: Number.NaN },
  ]) {
    assert.throws(() => clusterWilson95Interval([cell]), /integer|between|non-negative/u);
  }
});

test('a case missing from one configured trial can never be allTrialsPassed', () => {
  const statistics = aggregateTrialStatistics({
    trials: 3,
    observations: [
      observation(1, 'memory:alpha:0', 'memory', 'passed'),
      observation(2, 'memory:alpha:0', 'memory', 'passed'),
    ],
  });
  const alpha = statistics.cases[0];
  assert.equal(alpha?.passed, 2);
  assert.equal(alpha?.conclusive, 2);
  assert.equal(alpha?.passRate, 1);
  assert.equal(alpha?.allTrialsPassed, false);
  assert.equal(alpha?.passPower, null);
});

test('aggregation fails closed on duplicate, out-of-range, or unknown observations', () => {
  const base = mixedObservations();
  const first = base[0];
  assert.ok(first);
  assert.throws(
    () => aggregateTrialStatistics({ trials: 3, observations: [...base, first] }),
    /Duplicate trial case observation/u,
  );
  assert.throws(
    () =>
      aggregateTrialStatistics({
        trials: 3,
        observations: [observation(4, 'memory:alpha:0', 'memory', 'passed')],
      }),
    /trial index/u,
  );
  assert.throws(
    () =>
      aggregateTrialStatistics({
        trials: 3,
        observations: [observation(0, 'memory:alpha:0', 'memory', 'passed')],
      }),
    /trial index/u,
  );
  assert.throws(
    () =>
      aggregateTrialStatistics({
        trials: 3,
        observations: [
          { trial: 1, scenarioId: 'memory:alpha:0', family: 'memory', outcome: 'bogus' as never },
        ],
      }),
    /outcome/u,
  );
  assert.throws(() => aggregateTrialStatistics({ trials: 3, observations: [] }), /observation/u);
  assert.throws(() => aggregateTrialStatistics({ trials: 2.5, observations: base }), /integer/u);
  assert.throws(() => aggregateTrialStatistics({ trials: 0, observations: base }), /integer/u);
  assert.throws(
    () =>
      aggregateTrialStatistics({
        trials: 3,
        observations: [observation(1, '', 'memory', 'passed')],
      }),
    /scenarioId/u,
  );
  assert.throws(
    () =>
      aggregateTrialStatistics({
        trials: 3,
        observations: [observation(1, 'memory:alpha:0', '', 'passed')],
      }),
    /family/u,
  );
});
