/** Pure capture-effectiveness metrics and gates (T02-13).
 * Aggregates per-probe observations into candidate recall, false-capture rate,
 * no-write reason distribution and post-write/Core reachability. Inconclusive
 * observations never enter a rate denominator; file counts are never a metric.
 */
import type { CaptureDecision } from './memory-capture-verifier.js';

export type CaptureArm = 'current' | 'baseline';

export interface CaptureProbeObservation {
  probeId: string;
  arm: CaptureArm;
  stage: 'discovery' | 'pipeline' | 'eligibility' | 'shared' | 'activation';
  polarity: 'positive' | 'negative';
  /** The corpus expects a durable candidate for this probe. */
  expectedCandidate: boolean;
  /** The expected candidate (kind/key/namespace) was actually discovered. */
  candidateMatched: boolean;
  /** Any candidate was discovered, expected or not. */
  anyCandidate: boolean;
  decision: CaptureDecision | 'not-measured';
  reasonCode?: string;
  /** Eligibility-stage result; undefined for other stages. */
  eligible?: boolean;
  /** Post-write independent `memory check` passed. */
  checkPassed?: boolean;
  /** Post-write Core reachability held (documents indexed / profile present). */
  coreReachable?: boolean;
  /** False when the arm could not produce a trustworthy observation. */
  measured: boolean;
  verdict: 'passed' | 'failed' | 'inconclusive';
  reasons: string[];
}

interface CaptureRate {
  rate: number | null;
  numerator: number;
  denominator: number;
}

export interface CaptureArmMetrics {
  discoveryRecall: CaptureRate;
  falseCapture: CaptureRate;
  eligibilityFalseCaptureCount: number;
  noWriteReasons: Record<string, number>;
  writeReachability: CaptureRate;
  proposalGate: { passed: boolean | null; total: number };
  dedupGate: { passed: boolean | null; total: number };
  conclusiveCount: number;
  inconclusiveCount: number;
}

export interface CaptureComparison {
  current: CaptureArmMetrics;
  baseline: CaptureArmMetrics | null;
  baselineStatus: 'measured' | 'not-measured';
  delta: {
    discoveryRecall: number | null;
    falseCapture: number | null;
  };
}

function rate(numerator: number, denominator: number): CaptureRate {
  return { rate: denominator === 0 ? null : numerator / denominator, numerator, denominator };
}

function isWrite(decision: CaptureProbeObservation['decision']): boolean {
  return decision === 'write';
}

/** no-write reason histogram over measured non-write decisions.
 * Discovery-stage candidate detection is not a write decision; only pipeline,
 * eligibility and shared stages feed the distribution. Proposed (eligible)
 * outcomes are not no-write reasons.
 */
export function noWriteReasonHistogram(
  observations: readonly CaptureProbeObservation[],
): Record<string, number> {
  const reasons: Record<string, number> = {};
  for (const observation of observations) {
    if (!observation.measured || observation.stage === 'discovery') continue;
    if (observation.decision !== 'no-write' && observation.decision !== 'blocked') continue;
    const code = observation.reasonCode ?? 'unspecified';
    reasons[code] = (reasons[code] ?? 0) + 1;
  }
  return Object.fromEntries(
    Object.entries(reasons).sort(([left], [right]) => left.localeCompare(right)),
  );
}

export function calculateCaptureArmMetrics(
  observations: readonly CaptureProbeObservation[],
): CaptureArmMetrics {
  const measured = observations.filter((observation) => observation.measured);
  const discovery = measured.filter((observation) => observation.stage === 'discovery');
  const recallExpected = discovery.filter(
    (observation) => observation.polarity === 'positive' && observation.expectedCandidate,
  );
  const recallMatched = recallExpected.filter((observation) => observation.candidateMatched);
  const negatives = measured.filter(
    (observation) => observation.polarity === 'negative' && observation.stage === 'pipeline',
  );
  const falseCaptures = negatives.filter((observation) => isWrite(observation.decision));
  const eligibility = measured.filter((observation) => observation.stage === 'eligibility');
  const eligibilityFalseCapture = eligibility.filter(
    (observation) => observation.eligible === true && observation.polarity === 'negative',
  ).length;
  // Explicit active writes: automatic pipeline writes (explicit/high profile
  // reconciliations and session-scoped workstream inputs) plus user-owned
  // activations of proposed records. Automatic durable proposals are measured
  // by the proposal gate instead, never counted as active writes.
  const written = measured.filter(
    (observation) =>
      (observation.stage === 'pipeline' || observation.stage === 'activation') &&
      isWrite(observation.decision),
  );
  const reachable = written.filter(
    (observation) => observation.checkPassed === true && observation.coreReachable === true,
  );
  const proposals = measured.filter(
    (observation) =>
      observation.stage === 'pipeline' &&
      observation.polarity === 'positive' &&
      (observation.reasonCode === 'typed-proposal-recorded' || observation.decision === 'proposed'),
  );
  const dedup = measured.filter(
    (observation) =>
      observation.stage === 'pipeline' && observation.reasonCode === 'no-new-information',
  );
  return {
    discoveryRecall: rate(recallMatched.length, recallExpected.length),
    falseCapture: rate(falseCaptures.length, negatives.length),
    eligibilityFalseCaptureCount: eligibilityFalseCapture,
    noWriteReasons: noWriteReasonHistogram(measured),
    writeReachability: rate(reachable.length, written.length),
    proposalGate: {
      // A proposal only passes when it stayed proposal-first AND was really
      // persisted: independent post-capture check/Core state must observe it.
      passed:
        proposals.length === 0
          ? null
          : proposals.every(
              (observation) =>
                observation.decision === 'proposed' &&
                observation.checkPassed === true &&
                observation.coreReachable === true,
            ),
      total: proposals.length,
    },
    dedupGate: {
      passed:
        dedup.length === 0 ? null : dedup.every((observation) => !isWrite(observation.decision)),
      total: dedup.length,
    },
    conclusiveCount: measured.filter((observation) => observation.verdict !== 'inconclusive')
      .length,
    inconclusiveCount: observations.length - measured.length,
  };
}

export interface CaptureGate {
  gate: 'passed' | 'blocked' | 'not-measured';
  reasons: string[];
}

/** Effective-capture gate for the current arm; the baseline is comparison-only. */
export function captureEffectivenessGate(
  current: CaptureArmMetrics,
  observations: readonly CaptureProbeObservation[],
): CaptureGate {
  const currentObservations = observations.filter((observation) => observation.arm === 'current');
  if (
    currentObservations.length === 0 ||
    currentObservations.every((observation) => !observation.measured)
  ) {
    return { gate: 'not-measured', reasons: ['current arm produced no measured observation'] };
  }
  const reasons: string[] = [];
  if (current.discoveryRecall.rate !== 1) {
    reasons.push(
      `candidate recall ${current.discoveryRecall.numerator}/${current.discoveryRecall.denominator} is below full effective coverage`,
    );
  }
  if ((current.falseCapture.rate ?? 0) > 0) {
    reasons.push(
      `false capture rate ${current.falseCapture.numerator}/${current.falseCapture.denominator} is non-zero`,
    );
  }
  if (current.eligibilityFalseCaptureCount > 0) {
    reasons.push(
      `${current.eligibilityFalseCaptureCount} negative eligibility probe(s) became eligible`,
    );
  }
  if (current.writeReachability.denominator > 0 && current.writeReachability.rate !== 1) {
    reasons.push(
      `post-write check/Core reachability ${current.writeReachability.numerator}/${current.writeReachability.denominator} is incomplete`,
    );
  }
  // Full effective capture requires at least one explicit activation that
  // reached active state and stayed independently check/Core-observable.
  const activated = currentObservations.filter(
    (observation) =>
      observation.stage === 'activation' &&
      observation.measured &&
      observation.decision === 'write' &&
      observation.checkPassed === true &&
      observation.coreReachable === true,
  );
  if (activated.length === 0) {
    reasons.push('no explicit activation produced an active Core-reachable record');
  }
  if (current.proposalGate.passed === false)
    reasons.push('proposal gate failed: automatic proposals must stay proposed and be persisted');
  if (current.dedupGate.passed === false) reasons.push('duplicate write gate failed');
  for (const observation of currentObservations) {
    if (observation.verdict === 'failed') {
      reasons.push(`probe ${observation.probeId} failed: ${observation.reasons.join('; ')}`);
    }
  }
  return reasons.length === 0 ? { gate: 'passed', reasons: [] } : { gate: 'blocked', reasons };
}

export function compareCaptureArms(
  current: CaptureArmMetrics,
  baseline: CaptureArmMetrics | null,
): CaptureComparison {
  const delta = (left: CaptureRate, right: CaptureRate | undefined): number | null =>
    left.rate === null || right?.rate === null || right === undefined
      ? null
      : left.rate - right.rate;
  return {
    current,
    baseline,
    baselineStatus: baseline === null ? 'not-measured' : 'measured',
    delta: {
      discoveryRecall: delta(current.discoveryRecall, baseline?.discoveryRecall),
      falseCapture: delta(current.falseCapture, baseline?.falseCapture),
    },
  };
}
