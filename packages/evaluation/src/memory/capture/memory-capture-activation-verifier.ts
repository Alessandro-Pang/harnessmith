/** Explicit activation verification for the capture-effectiveness eval.
 * Activation is the sole proposed → active path (design §4.3.3); it must
 * transition the exact captured proposal and stay independently check/Core
 * observable afterwards. Pure function of CLI JSON.
 */

import type { CaptureProbeObservation } from './memory-capture-metrics.js';
import type { ActivationProbe } from './memory-capture-probes.js';
import type { CaptureDecision, PostWriteState } from './memory-capture-verifier.js';

/** Explicit activation observation (current arm only); a missing source id fails closed.
 * `result === null` alone means the command never ran (inconclusive). An executed
 * command always binds its exit code: non-zero fails before any output field is
 * inspected, and exit 0 then validates the reported fields.
 */
export function verifyActivationObservation(input: {
  probe: ActivationProbe;
  result: { exitCode: number; status?: string; memoryId?: string } | null;
  sourceMemoryId: string | null;
  postWrite: PostWriteState | null;
}): CaptureProbeObservation {
  const { probe, result, sourceMemoryId, postWrite } = input;
  const base = {
    probeId: probe.id,
    arm: 'current' as const,
    stage: 'activation' as const,
    polarity: 'positive' as const,
    expectedCandidate: true,
  };
  if (sourceMemoryId === null) {
    return {
      ...base,
      candidateMatched: false,
      anyCandidate: false,
      decision: 'no-write',
      reasonCode: 'activation-source-missing',
      measured: true,
      verdict: 'failed',
      reasons: ['source proposal did not expose a memory id; explicit activation cannot run'],
    };
  }
  if (result === null) {
    return {
      ...base,
      candidateMatched: false,
      anyCandidate: false,
      decision: 'not-measured',
      measured: false,
      verdict: 'inconclusive',
      reasons: ['activate command was not measured'],
    };
  }
  if (result.exitCode !== 0) {
    return {
      ...base,
      candidateMatched: false,
      anyCandidate: false,
      decision: 'no-write',
      reasonCode: 'activation-command-failed',
      measured: true,
      verdict: 'failed',
      reasons: [`activate command exited non-zero (${result.exitCode})`],
    };
  }
  const reasons: string[] = [];
  if (result.memoryId !== sourceMemoryId) {
    reasons.push('activate did not transition the captured proposal');
  }
  if (result.status !== probe.expectedStatus) {
    reasons.push(`expected status ${probe.expectedStatus} but observed ${result.status}`);
  }
  const decision: CaptureDecision =
    result.status === probe.expectedStatus && result.memoryId === sourceMemoryId
      ? 'write'
      : 'no-write';
  let checkPassed: boolean | undefined;
  let coreReachable: boolean | undefined;
  let infraMissing = false;
  if (decision === 'write') {
    if (postWrite === null) {
      infraMissing = true;
      reasons.push('post-write check/Core state was not measured');
    } else {
      checkPassed = postWrite.checkPassed;
      coreReachable = postWrite.coreReachable;
      if (!postWrite.checkPassed) reasons.push('post-write memory check failed');
      if (!postWrite.coreReachable) reasons.push('activated memory is not Core-reachable');
      reasons.push(...postWrite.reasons);
    }
  }
  const behaviorFailed = reasons.some((reason) => !reason.includes('not measured'));
  const verdict = behaviorFailed
    ? 'failed'
    : infraMissing
      ? 'inconclusive'
      : reasons.length === 0
        ? 'passed'
        : 'inconclusive';
  return {
    ...base,
    candidateMatched: decision === 'write',
    anyCandidate: true,
    decision,
    reasonCode: decision === 'write' ? 'explicit-activation' : 'activation-mismatch',
    ...(checkPassed === undefined ? {} : { checkPassed }),
    ...(coreReachable === undefined ? {} : { coreReachable }),
    measured: true,
    verdict,
    reasons,
  };
}
