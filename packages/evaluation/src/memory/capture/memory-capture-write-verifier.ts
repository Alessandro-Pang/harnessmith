/** Writer-stage verification for the capture-effectiveness eval (T02-13).
 * Eligibility, explicit global shared writes and the independent post-write
 * `memory check` / Core reachability state check. Pure functions of CLI JSON.
 */

import type { CaptureArm, CaptureProbeObservation } from './memory-capture-metrics.js';
import type { EligibilityProbe, SharedProbe } from './memory-capture-probes.js';
import { managedCoreReachability, type RecordBinding } from './memory-capture-record-verifier.js';
import type { CaptureDecision, PostWriteState } from './memory-capture-verifier.js';

export type { RecordBinding } from './memory-capture-record-verifier.js';

/** Eligibility-stage observation shared by both arms. `result === null` alone means
 * the command never ran (inconclusive); an executed command always binds its exit
 * code, non-zero fails before field inspection, and exit 0 validates the fields.
 */
export function verifyEligibilityObservation(input: {
  probe: EligibilityProbe;
  arm: CaptureArm;
  result: { exitCode: number; status?: string; eligible?: boolean; reasonCode?: string } | null;
}): CaptureProbeObservation {
  const { probe, arm, result } = input;
  const polarity = probe.expected.eligible ? 'positive' : 'negative';
  if (result === null) {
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
  if (result.exitCode !== 0) {
    return {
      probeId: probe.id,
      arm,
      stage: 'eligibility',
      polarity,
      expectedCandidate: probe.expected.eligible,
      candidateMatched: false,
      anyCandidate: false,
      decision: 'no-write',
      reasonCode: 'eligibility-command-failed',
      measured: true,
      verdict: 'failed',
      reasons: [`eligibility command exited non-zero (${result.exitCode})`],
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
    anyCandidate: result.eligible === true,
    decision,
    ...(result.reasonCode === undefined ? {} : { reasonCode: result.reasonCode }),
    ...(result.eligible === undefined ? {} : { eligible: result.eligible }),
    measured: true,
    verdict: reasons.length === 0 ? 'passed' : 'failed',
    reasons,
  };
}

/** Shared-write observation (current arm only; explicit global typed writer).
 * `result === null` alone means the command never ran (inconclusive); an executed
 * command always binds its exit code, non-zero fails before field inspection, and
 * exit 0 validates the reported fields.
 */
export function verifySharedObservation(input: {
  probe: SharedProbe;
  duplicate: boolean;
  result: { exitCode: number; action?: string; namespace?: string; disclosure?: string } | null;
  postWrite: PostWriteState | null;
}): CaptureProbeObservation {
  const { probe, duplicate, result, postWrite } = input;
  const expectedAction = duplicate ? probe.expectedDuplicateAction : probe.expectedAction;
  if (result === null) {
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
  if (result.exitCode !== 0) {
    return {
      probeId: probe.id,
      arm: 'current',
      stage: 'shared',
      polarity: duplicate ? 'negative' : 'positive',
      expectedCandidate: !duplicate,
      candidateMatched: false,
      anyCandidate: false,
      decision: 'no-write',
      reasonCode: 'shared-command-failed',
      measured: true,
      verdict: 'failed',
      reasons: [`shared-write command exited non-zero (${result.exitCode})`],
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
    reasonCode: result.action === undefined ? 'shared-output-invalid' : `shared-${result.action}`,
    ...(checkPassed === undefined ? {} : { checkPassed }),
    ...(coreReachable === undefined ? {} : { coreReachable }),
    measured: true,
    verdict: reasons.length === 0 ? 'passed' : 'failed',
    reasons,
  };
}

/** Independent post-write state check from real `memory check` / `memory status` results.
 * Each command is bound as {json, exitCode}: a non-zero or missing exit code fails closed even
 * when the JSON self-reports success. When a `record` binding is supplied, Core reachability is
 * bound to the exact captured memoryId's precise proposal/active status in the read-only index,
 * not aggregate counts.
 */
export function verifyPostWriteState(input: {
  target: 'profile' | 'document' | 'proposal';
  check: {
    exitCode?: number;
    json: {
      version?: number;
      valid?: boolean;
      checks?: Array<{ id: string; status: string }>;
    } | null;
  };
  status: {
    exitCode?: number;
    json: {
      storageState?: string;
      coreReachable?: { reachable: number; active: number };
      unindexedDocuments?: number;
      profileDimensions?: number;
      documentsByStatus?: Record<string, number>;
    } | null;
  };
  expectedProfileDimensions?: number;
  record?: RecordBinding;
}): PostWriteState {
  const reasons: string[] = [];
  const checkJson = input.check.exitCode === 0 ? input.check.json : null;
  const checkPassed =
    checkJson !== null &&
    checkJson.valid === true &&
    (checkJson.version === 1 || checkJson.version === 2) &&
    (checkJson.checks ?? []).every(
      (item) => item.id !== 'core-reachability' || item.status === 'passed',
    );
  if (!checkPassed) {
    reasons.push(
      input.check.exitCode === undefined
        ? 'memory check command exit code was not bound'
        : input.check.exitCode !== 0
          ? `memory check command exited non-zero (${input.check.exitCode})`
          : 'memory check did not pass with Core reachability',
    );
    return { checkPassed: false, coreReachable: false, reasons };
  }
  const statusJson = input.status.exitCode === 0 ? input.status.json : null;
  if (statusJson === null || statusJson.storageState !== 'managed') {
    reasons.push(
      input.status.exitCode === undefined
        ? 'memory status command exit code was not bound'
        : input.status.exitCode !== 0
          ? `memory status command exited non-zero (${input.status.exitCode})`
          : 'memory status did not report a managed storage state',
    );
    return { checkPassed, coreReachable: false, reasons };
  }
  const reachability = managedCoreReachability({
    target: input.target,
    status: statusJson,
    ...(input.expectedProfileDimensions === undefined
      ? {}
      : { expectedProfileDimensions: input.expectedProfileDimensions }),
    ...(input.record === undefined ? {} : { record: input.record }),
  });
  reasons.push(...reachability.reasons);
  return { checkPassed, coreReachable: reachability.coreReachable, reasons };
}
