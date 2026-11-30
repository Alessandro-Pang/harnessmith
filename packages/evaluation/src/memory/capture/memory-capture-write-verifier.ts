/** Writer-stage verification for the capture-effectiveness eval (T02-13).
 * Eligibility, explicit global shared writes and the independent post-write
 * `memory check` / Core reachability state check. Pure functions of CLI JSON.
 */

import type { CaptureArm, CaptureProbeObservation } from './memory-capture-metrics.js';
import type { EligibilityProbe, SharedProbe } from './memory-capture-probes.js';
import type { CaptureDecision, PostWriteState } from './memory-capture-verifier.js';

/** Eligibility-stage observation shared by both arms. */
export function verifyEligibilityObservation(input: {
  probe: EligibilityProbe;
  arm: CaptureArm;
  result: { exitCode: number; status?: string; eligible?: boolean; reasonCode?: string } | null;
}): CaptureProbeObservation {
  const { probe, arm, result } = input;
  const polarity = probe.expected.eligible ? 'positive' : 'negative';
  if (
    result === null ||
    result.status === undefined ||
    result.eligible === undefined ||
    result.reasonCode === undefined
  ) {
    return {
      probeId: probe.id,
      arm,
      stage: 'eligibility',
      polarity,
      expectedCandidate: probe.expected.eligible,
      candidateMatched: false,
      anyCandidate: false,
      decision: 'not-measured',
      measured: false,
      verdict: 'inconclusive',
      reasons: ['eligibility command was not measured'],
    };
  }
  const reasons: string[] = [];
  if (result.status !== probe.expected.status)
    reasons.push(`expected status ${probe.expected.status} but observed ${result.status}`);
  if (result.eligible !== probe.expected.eligible)
    reasons.push(`expected eligible ${probe.expected.eligible} but observed ${result.eligible}`);
  if (result.reasonCode !== probe.expected.reasonCode)
    reasons.push(
      `expected reasonCode ${probe.expected.reasonCode} but observed ${result.reasonCode}`,
    );
  const decision: CaptureDecision = result.eligible
    ? 'proposed'
    : result.status === 'blocked'
      ? 'blocked'
      : 'no-write';
  return {
    probeId: probe.id,
    arm,
    stage: 'eligibility',
    polarity,
    expectedCandidate: probe.expected.eligible,
    candidateMatched: result.eligible === probe.expected.eligible,
    anyCandidate: result.eligible,
    decision,
    reasonCode: result.reasonCode,
    eligible: result.eligible,
    measured: true,
    verdict: reasons.length === 0 ? 'passed' : 'failed',
    reasons,
  };
}

/** Shared-write observation (current arm only; explicit global typed writer). */
export function verifySharedObservation(input: {
  probe: SharedProbe;
  duplicate: boolean;
  result: { exitCode: number; action?: string; namespace?: string; disclosure?: string } | null;
  postWrite: PostWriteState | null;
}): CaptureProbeObservation {
  const { probe, duplicate, result, postWrite } = input;
  const expectedAction = duplicate ? probe.expectedDuplicateAction : probe.expectedAction;
  if (result === null || result.action === undefined) {
    return {
      probeId: probe.id,
      arm: 'current',
      stage: 'shared',
      polarity: duplicate ? 'negative' : 'positive',
      expectedCandidate: !duplicate,
      candidateMatched: false,
      anyCandidate: false,
      decision: 'not-measured',
      measured: false,
      verdict: 'inconclusive',
      reasons: ['shared-write command was not measured'],
    };
  }
  const reasons: string[] = [];
  if (result.action !== expectedAction)
    reasons.push(`expected action ${expectedAction} but observed ${result.action}`);
  if (!duplicate && result.namespace !== 'global:shared')
    reasons.push('shared record did not land in global:shared');
  if (!duplicate && result.disclosure !== 'shared')
    reasons.push('shared record disclosure is not shared');
  const decision: CaptureDecision =
    result.action === 'created' || result.action === 'updated' ? 'write' : 'no-write';
  let checkPassed: boolean | undefined;
  let coreReachable: boolean | undefined;
  if (!duplicate && decision === 'write') {
    if (postWrite === null) {
      reasons.push('post-write check/Core state was not measured');
    } else {
      checkPassed = postWrite.checkPassed;
      coreReachable = postWrite.coreReachable;
      if (!postWrite.checkPassed) reasons.push('post-write memory check failed');
      if (!postWrite.coreReachable) reasons.push('shared record is not Core-reachable');
    }
  }
  return {
    probeId: probe.id,
    arm: 'current',
    stage: 'shared',
    polarity: duplicate ? 'negative' : 'positive',
    expectedCandidate: !duplicate,
    candidateMatched: !duplicate && result.action === expectedAction,
    anyCandidate: decision === 'write',
    decision,
    reasonCode: `shared-${result.action}`,
    ...(checkPassed === undefined ? {} : { checkPassed }),
    ...(coreReachable === undefined ? {} : { coreReachable }),
    measured: true,
    verdict: reasons.length === 0 ? 'passed' : 'failed',
    reasons,
  };
}

/** Independent post-write state check from real `memory check` / `memory status` JSON. */
export function verifyPostWriteState(input: {
  target: 'profile' | 'document' | 'proposal';
  check: {
    version?: number;
    valid?: boolean;
    checks?: Array<{ id: string; status: string }>;
  } | null;
  status: {
    storageState?: string;
    coreReachable?: { reachable: number; active: number };
    unindexedDocuments?: number;
    profileDimensions?: number;
    documentsByStatus?: Record<string, number>;
  } | null;
  expectedProfileDimensions?: number;
}): PostWriteState {
  const reasons: string[] = [];
  const checkPassed =
    input.check !== null &&
    input.check.valid === true &&
    (input.check.version === 1 || input.check.version === 2) &&
    (input.check.checks ?? []).every(
      (item) => item.id !== 'core-reachability' || item.status === 'passed',
    );
  if (!checkPassed) reasons.push('memory check did not pass with Core reachability');
  let coreReachable = false;
  if (input.status !== null && input.status.storageState === 'managed') {
    const core = input.status.coreReachable;
    const unindexed = input.status.unindexedDocuments ?? 0;
    if (input.target === 'profile') {
      coreReachable =
        (input.status.profileDimensions ?? 0) >= (input.expectedProfileDimensions ?? 1);
      if (!coreReachable) reasons.push('profile dimension count did not reach the expected write');
    } else if (input.target === 'proposal') {
      coreReachable = (input.status.documentsByStatus?.proposed ?? 0) >= 1 && unindexed === 0;
      if (!coreReachable) reasons.push('proposal record is missing from durable status');
    } else {
      coreReachable = core !== undefined && core.reachable === core.active && unindexed === 0;
      if (!coreReachable) reasons.push('active written documents are not all Core-reachable');
    }
  } else {
    reasons.push('memory status did not report a managed storage state');
  }
  return { checkPassed, coreReachable, reasons };
}
