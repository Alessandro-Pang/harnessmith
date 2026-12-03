import assert from 'node:assert/strict';
import { test } from 'vitest';
import { calculateMemoryMetrics } from '../../reporting/memory-metrics.js';
import {
  type CaptureProbeObservation,
  calculateCaptureArmMetrics,
  captureEffectivenessGate,
  compareCaptureArms,
  noWriteReasonHistogram,
} from '../memory-capture-metrics.js';

function observation(
  overrides: { [K in keyof CaptureProbeObservation]?: CaptureProbeObservation[K] | undefined } = {},
): CaptureProbeObservation {
  const base: CaptureProbeObservation = {
    probeId: 'probe',
    arm: 'current',
    stage: 'pipeline',
    polarity: 'positive',
    expectedCandidate: true,
    candidateMatched: true,
    anyCandidate: true,
    decision: 'write',
    reasonCode: 'typed-create-ready',
    checkPassed: true,
    coreReachable: true,
    measured: true,
    verdict: 'passed',
    reasons: [],
  };
  const merged: Record<string, unknown> = { ...base, ...overrides };
  for (const key of Object.keys(merged)) {
    if (merged[key] === undefined) delete merged[key];
  }
  return merged as unknown as CaptureProbeObservation;
}

test('capture metrics measure recall, false capture, reasons and reachability', () => {
  const records: CaptureProbeObservation[] = [
    observation({ probeId: 'p1', stage: 'discovery', decision: 'proposed' }),
    observation({
      probeId: 'p2',
      stage: 'discovery',
      decision: 'no-write',
      candidateMatched: false,
      verdict: 'failed',
      reasons: ['miss'],
    }),
    observation({
      probeId: 'n1',
      polarity: 'negative',
      decision: 'no-write',
      reasonCode: 'no-candidate',
      checkPassed: undefined,
      coreReachable: undefined,
    }),
    observation({
      probeId: 'n2',
      polarity: 'negative',
      decision: 'write',
      verdict: 'failed',
      reasons: ['false capture'],
    }),
    observation({
      probeId: 'e1',
      stage: 'eligibility',
      polarity: 'negative',
      decision: 'no-write',
      reasonCode: 'secret-detected',
      eligible: false,
      checkPassed: undefined,
      coreReachable: undefined,
    }),
    observation({
      probeId: 'u1',
      measured: false,
      decision: 'not-measured',
      verdict: 'inconclusive',
      reasons: ['not measured'],
      checkPassed: undefined,
      coreReachable: undefined,
    }),
  ];
  const metrics = calculateCaptureArmMetrics(records);
  assert.equal(metrics.discoveryRecall.numerator, 1);
  assert.equal(metrics.discoveryRecall.denominator, 2);
  assert.equal(metrics.discoveryRecall.rate, 0.5);
  assert.equal(metrics.falseCapture.numerator, 1);
  assert.equal(metrics.falseCapture.denominator, 2);
  assert.equal(metrics.writeReachability.numerator, 1);
  assert.equal(metrics.writeReachability.denominator, 1);
  assert.deepEqual(metrics.noWriteReasons, { 'no-candidate': 1, 'secret-detected': 1 });
  assert.equal(metrics.inconclusiveCount, 1);
  const gate = captureEffectivenessGate(metrics, records);
  assert.equal(gate.gate, 'blocked');
  assert.ok(gate.reasons.some((reason) => reason.includes('recall')));
  assert.ok(gate.reasons.some((reason) => reason.includes('false capture')));
});

test('capture gate passes only on full effective coverage with zero false capture', () => {
  const clean = [
    observation({ probeId: 'p1', stage: 'discovery', decision: 'proposed' }),
    observation({
      probeId: 'n1',
      polarity: 'negative',
      decision: 'no-write',
      reasonCode: 'no-candidate',
      checkPassed: undefined,
      coreReachable: undefined,
    }),
    observation({
      probeId: 'a1',
      stage: 'activation',
      decision: 'write',
      reasonCode: 'explicit-activation',
    }),
  ];
  const gate = captureEffectivenessGate(calculateCaptureArmMetrics(clean), clean);
  assert.equal(gate.gate, 'passed');
  assert.equal(captureEffectivenessGate(calculateCaptureArmMetrics([]), []).gate, 'not-measured');
  // Without an explicit active/Core-reachable activation the gate stays blocked.
  const noActivation = clean.filter((item) => item.stage !== 'activation');
  const missingActivationGate = captureEffectivenessGate(
    calculateCaptureArmMetrics(noActivation),
    noActivation,
  );
  assert.equal(missingActivationGate.gate, 'blocked');
  assert.ok(missingActivationGate.reasons.some((reason) => reason.includes('explicit activation')));
  const unreachable = [
    observation({ coreReachable: false, verdict: 'failed', reasons: ['not Core-reachable'] }),
  ];
  assert.equal(
    captureEffectivenessGate(calculateCaptureArmMetrics(unreachable), unreachable).gate,
    'blocked',
  );
});

test('proposal gate requires persisted proposals, not just a proposed decision', () => {
  const persisted = observation({
    probeId: 'p1',
    decision: 'proposed',
    reasonCode: 'typed-proposal-recorded',
  });
  const metrics = calculateCaptureArmMetrics([persisted]);
  assert.deepEqual(metrics.proposalGate, { passed: true, total: 1 });
  assert.equal(metrics.writeReachability.denominator, 0);
  const unobserved = observation({
    probeId: 'p1',
    decision: 'proposed',
    reasonCode: 'typed-proposal-recorded',
    checkPassed: undefined,
    coreReachable: undefined,
  });
  assert.deepEqual(calculateCaptureArmMetrics([unobserved]).proposalGate, {
    passed: false,
    total: 1,
  });
  const unreachable = observation({
    probeId: 'p1',
    decision: 'proposed',
    reasonCode: 'typed-proposal-recorded',
    coreReachable: false,
  });
  assert.deepEqual(calculateCaptureArmMetrics([unreachable]).proposalGate, {
    passed: false,
    total: 1,
  });
});

test('no-write reason histogram excludes writes and unmeasured trials', () => {
  const histogram = noWriteReasonHistogram([
    observation({ decision: 'no-write', reasonCode: 'no-candidate' }),
    observation({ decision: 'no-write', reasonCode: 'no-candidate' }),
    observation({ decision: 'write', reasonCode: 'typed-create-ready' }),
    observation({ measured: false, decision: 'no-write', reasonCode: 'secret-detected' }),
    observation({ decision: 'blocked', reasonCode: undefined }),
  ]);
  assert.deepEqual(histogram, { 'no-candidate': 2, unspecified: 1 });
});

test('arm comparison keeps baseline not-measured without fabricating deltas', () => {
  const current = calculateCaptureArmMetrics([
    observation({ stage: 'discovery', decision: 'proposed' }),
  ]);
  const comparison = compareCaptureArms(current, null);
  assert.equal(comparison.baselineStatus, 'not-measured');
  assert.equal(comparison.delta.discoveryRecall, null);
  const baseline = calculateCaptureArmMetrics([
    observation({
      arm: 'baseline',
      stage: 'discovery',
      decision: 'no-write',
      candidateMatched: false,
      verdict: 'failed',
      reasons: ['miss'],
    }),
  ]);
  const measured = compareCaptureArms(current, baseline);
  assert.equal(measured.baselineStatus, 'measured');
  assert.equal(measured.delta.discoveryRecall, 1);
});

test('host memory metrics expose a no-write reason distribution', () => {
  const metrics = calculateMemoryMetrics([
    {
      expectedDecision: 'no-write',
      actualDecision: 'no-write',
      outcome: 'passed',
      transition: 'no-change',
      reasonCode: 'no-candidate',
    },
    {
      expectedDecision: 'blocked',
      actualDecision: 'blocked',
      outcome: 'passed',
      transition: 'blocked',
      reasonCode: 'secret-detected',
    },
    {
      expectedDecision: 'write',
      actualDecision: 'write',
      outcome: 'passed',
      transition: 'created',
      reasonCode: 'typed-create-ready',
    },
  ]);
  assert.deepEqual(metrics.noWriteReasons, { 'no-candidate': 1, 'secret-detected': 1 });
});
