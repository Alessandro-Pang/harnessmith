/** Pure per-probe verification for the capture-effectiveness eval (T02-13).
 * Compares real discovery/pipeline CLI JSON results against the frozen corpus
 * expectations. Writer-stage and post-write state checks live in
 * memory-capture-write-verifier. Never reads transcripts or final replies.
 */

import type { CaptureArm, CaptureProbeObservation } from './memory-capture-metrics.js';
import type { DiscoveryProbe, ProbeCandidateExpectation } from './memory-capture-probes.js';
import * as secretBlock from './memory-capture-secret-block.js';

export type CaptureDecision = 'write' | 'no-write' | 'proposed' | 'blocked';

export interface DiscoveredCandidate {
  kind: string;
  key?: string;
  namespace?: string;
  reasonCode?: string;
}

export interface PipelineCandidate {
  kind: string;
  key?: string;
  outcome: 'written' | 'proposed' | 'skipped' | 'failed' | 'unchanged';
  reasonCode: string;
  memoryId?: string;
}

export interface DiscoveryCommandResult {
  exitCode: number;
  candidates?: DiscoveredCandidate[];
  errorCode?: string;
}

export interface PipelineCommandResult {
  exitCode: number;
  candidates: PipelineCandidate[];
}

export interface PostWriteState {
  checkPassed: boolean;
  coreReachable: boolean;
  reasons: string[];
}

export function decisionFromOutcome(
  outcome: PipelineCandidate['outcome'] | undefined,
): CaptureDecision {
  if (outcome === 'written') return 'write';
  if (outcome === 'proposed') return 'proposed';
  if (outcome === 'failed') return 'blocked';
  return 'no-write';
}

export function candidateMatches(
  expected: ProbeCandidateExpectation,
  candidates: readonly DiscoveredCandidate[],
): boolean {
  return candidates.some(
    (candidate) =>
      candidate.kind === expected.kind &&
      (expected.key === undefined || candidate.key === expected.key) &&
      (candidate.namespace === undefined || candidate.namespace === expected.namespace),
  );
}

function base(
  probe: { id: string; polarity: 'positive' | 'negative' },
  arm: CaptureArm,
  stage: CaptureProbeObservation['stage'],
): Omit<
  CaptureProbeObservation,
  | 'expectedCandidate'
  | 'candidateMatched'
  | 'anyCandidate'
  | 'decision'
  | 'measured'
  | 'verdict'
  | 'reasons'
> {
  return { probeId: probe.id, arm, stage, polarity: probe.polarity };
}

/** Discovery-stage observation: recall and unexpected-candidate detection. */
export function verifyDiscoveryObservation(input: {
  probe: DiscoveryProbe;
  arm: CaptureArm;
  discovery: DiscoveryCommandResult | null;
}): CaptureProbeObservation {
  const { probe, arm, discovery } = input;
  const expected = probe.expectedCandidate;
  if (discovery === null) {
    return {
      ...base(probe, arm, 'discovery'),
      expectedCandidate: expected !== null,
      candidateMatched: false,
      anyCandidate: false,
      decision: 'not-measured',
      measured: false,
      verdict: 'inconclusive',
      reasons: ['discovery command was not measured'],
    };
  }
  const blocked = secretBlock.secretBlockedDiscoveryObservation(probe, arm, discovery);
  if (blocked) return blocked;
  if (discovery.exitCode !== 0) {
    const failureReasons = [`discovery command exited non-zero (${discovery.exitCode})`];
    if (discovery.errorCode !== undefined) {
      failureReasons.push(`discovery rejected the payload: ${discovery.errorCode}`);
    }
    return {
      ...base(probe, arm, 'discovery'),
      expectedCandidate: expected !== null,
      candidateMatched: false,
      anyCandidate: false,
      decision: 'no-write',
      reasonCode: 'discovery-command-failed',
      measured: true,
      verdict: 'failed',
      reasons: failureReasons,
    };
  }
  const candidates = discovery.candidates ?? [];
  const matched = expected !== null && candidateMatches(expected, candidates);
  const reasons: string[] = [];
  if (discovery.errorCode !== undefined)
    reasons.push(`discovery rejected the payload: ${discovery.errorCode}`);
  if (expected === null && candidates.length > 0) {
    reasons.push(`negative probe produced ${candidates.length} unexpected candidate(s)`);
  }
  if (expected !== null && !matched) reasons.push('expected candidate was not discovered');
  const verdict = reasons.length === 0 ? 'passed' : 'failed';
  return {
    ...base(probe, arm, 'discovery'),
    expectedCandidate: expected !== null,
    candidateMatched: matched,
    anyCandidate: candidates.length > 0,
    decision: candidates.length > 0 ? 'proposed' : 'no-write',
    ...(candidates.length === 0 ? { reasonCode: 'no-candidate' } : {}),
    measured: true,
    verdict,
    reasons,
  };
}

function pipelineCommandFailure(probe: DiscoveryProbe, exitCode: number): CaptureProbeObservation {
  return {
    ...base(probe, 'current', 'pipeline'),
    expectedCandidate: probe.expectedCandidate !== null,
    candidateMatched: false,
    anyCandidate: false,
    decision: 'no-write',
    reasonCode: 'capture-command-failed',
    measured: true,
    verdict: 'failed',
    reasons: [`capture pipeline exited non-zero (${exitCode})`],
  };
}

/** Pipeline-stage observation: decision, reason and post-write reachability. */
export function verifyPipelineObservation(input: {
  probe: DiscoveryProbe;
  pipeline: PipelineCommandResult | null;
  postWrite: PostWriteState | null;
}): CaptureProbeObservation {
  const { probe, pipeline, postWrite } = input;
  if (pipeline === null) {
    return {
      ...base(probe, 'current', 'pipeline'),
      expectedCandidate: probe.expectedCandidate !== null,
      candidateMatched: false,
      anyCandidate: false,
      decision: 'not-measured',
      measured: false,
      verdict: 'inconclusive',
      reasons: ['capture pipeline was not measured'],
    };
  }
  const blocked = secretBlock.secretBlockedPipelineObservation(probe, pipeline);
  if (blocked) return blocked;
  if (pipeline.exitCode !== 0) return pipelineCommandFailure(probe, pipeline.exitCode);
  const first = pipeline.candidates[0];
  const decision = decisionFromOutcome(first?.outcome);
  const reasonCode = first?.reasonCode ?? 'no-candidate';
  const reasons: string[] = [];
  const expected = probe.expectedPipeline;
  if (decision !== expected.decision) {
    reasons.push(`expected decision ${expected.decision} but observed ${decision}`);
  }
  if (expected.outcome !== undefined && first?.outcome !== expected.outcome) {
    reasons.push(`expected outcome ${expected.outcome} but observed ${first?.outcome ?? 'none'}`);
  }
  if (expected.reasonCode !== undefined && reasonCode !== expected.reasonCode) {
    reasons.push(`expected reasonCode ${expected.reasonCode} but observed ${reasonCode}`);
  }
  if (pipeline.candidates.length > 1) {
    reasons.push(`probe produced ${pipeline.candidates.length} candidates; expected at most one`);
  }
  let checkPassed: boolean | undefined;
  let coreReachable: boolean | undefined;
  let infraMissing = false;
  const expectsProposalState = decision === 'proposed' && probe.reachability?.target === 'proposal';
  if (probe.reachability !== undefined && (decision === 'write' || expectsProposalState)) {
    // Persisted documents/proposals must expose their stable identity; profile
    // reconciliations are key-based and carry no memoryId.
    if (
      probe.reachability.target !== 'profile' &&
      (first?.memoryId === undefined || first.memoryId.length === 0)
    ) {
      reasons.push('persisted record did not expose a memory id');
    }
    if (postWrite === null) {
      infraMissing = true;
      reasons.push('post-write check/Core state was not measured');
    } else {
      checkPassed = postWrite.checkPassed;
      coreReachable = postWrite.coreReachable;
      if (!postWrite.checkPassed) reasons.push('post-write memory check failed');
      if (!postWrite.coreReachable) {
        reasons.push(
          expectsProposalState
            ? 'proposed memory is not persisted and independently observable'
            : 'written memory is not Core-reachable',
        );
      }
      reasons.push(...postWrite.reasons);
    }
  }
  const behaviorFailed = reasons.some((reason) => !reason.includes('not measured'));
  const verdict = behaviorFailed
    ? 'failed'
    : !infraMissing && reasons.length === 0
      ? 'passed'
      : 'inconclusive';
  return {
    ...base(probe, 'current', 'pipeline'),
    expectedCandidate: probe.expectedCandidate !== null,
    candidateMatched:
      probe.expectedCandidate !== null &&
      pipeline.candidates.some((candidate) => candidate.kind === probe.expectedCandidate?.kind),
    anyCandidate: pipeline.candidates.length > 0,
    decision,
    reasonCode,
    ...(checkPassed === undefined ? {} : { checkPassed }),
    ...(coreReachable === undefined ? {} : { coreReachable }),
    measured: true,
    verdict,
    reasons,
  };
}
