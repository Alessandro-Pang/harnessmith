import type { Runtime } from '../../../types.js';
import type { MemoryCandidate } from '../input/memory-candidate-discovery.js';
import { evaluateCaptureEligibility } from '../input/memory-capture-eligibility.js';
import { SimulatedCrashError } from '../storage/write/write-journal.js';
import type { CaptureEventOutcome } from './capture-events.js';
import type { CapturePipelineFault, CapturePipelineInput } from './capture-pipeline.js';
import {
  candidateSemanticDigest,
  candidateTarget,
  eligibilityInputFor,
  existingMatchFor,
  mappedReason,
} from './capture-stage.js';
import { reconcileProfileCandidate, writeCandidateRecord } from './capture-writer.js';

export interface CaptureCandidateResult {
  kind: MemoryCandidate['kind'];
  key?: string;
  candidateDigest?: string;
  outcome: CaptureEventOutcome;
  reasonCode: string;
  memoryId?: string;
}

/** Eligibility + typed writer/proposal for one discovered candidate. */
export function captureOneCandidate(
  runtime: Runtime,
  scopeInput: string,
  input: CapturePipelineInput,
  candidate: MemoryCandidate,
  authorized: boolean,
  now: string,
  fault?: CapturePipelineFault,
): CaptureCandidateResult {
  const base = {
    kind: candidate.kind,
    ...(candidate.key === undefined ? {} : { key: candidate.key }),
    ...(candidate.sourceDigest === undefined ? {} : { candidateDigest: candidate.sourceDigest }),
  };
  const fail = (reasonCode: string): CaptureCandidateResult => ({
    ...base,
    outcome: 'failed',
    reasonCode,
  });
  try {
    if (input.taskReadOnly && candidate.kind !== 'profile') {
      return { ...base, outcome: 'skipped', reasonCode: 'task-read-only' };
    }
    const { scope, rootInitialized } = candidateTarget(runtime, scopeInput, candidate);
    const semanticDigest = candidateSemanticDigest(candidate);
    const existingMatch = existingMatchFor(
      runtime,
      scopeInput,
      candidate,
      scope,
      rootInitialized,
      semanticDigest,
    );
    const eligibility = evaluateCaptureEligibility(
      eligibilityInputFor(candidate, input, authorized, rootInitialized, existingMatch),
    );
    if (!eligibility.eligible) {
      const outcome: CaptureEventOutcome =
        eligibility.status === 'proposed'
          ? 'proposed'
          : eligibility.status === 'unchanged'
            ? 'skipped'
            : 'failed';
      return { ...base, outcome, reasonCode: mappedReason(eligibility.reasonCode) };
    }

    if (candidate.kind === 'profile') {
      const reconciled = reconcileProfileCandidate(runtime, candidate, now);
      return { ...base, outcome: reconciled.outcome, reasonCode: reconciled.reasonCode };
    }

    if (candidate.namespace === 'project' && scope?.rootKind !== 'project') {
      return { ...base, outcome: 'skipped', reasonCode: 'namespace-mismatch' };
    }
    if (!scope) {
      return { ...base, outcome: 'proposed', reasonCode: 'uninitialized' };
    }
    const written = writeCandidateRecord(
      runtime,
      scopeInput,
      candidate,
      scope.namespace,
      semanticDigest,
      now,
      fault,
    );
    return {
      ...base,
      outcome: written.isProposal ? 'proposed' : 'written',
      reasonCode: written.isProposal ? 'typed-proposal-recorded' : 'typed-create-ready',
      memoryId: written.memoryId,
    };
  } catch (error) {
    if (error instanceof SimulatedCrashError) throw error;
    const code = (error as { code?: string }).code;
    if (typeof code === 'string') return fail(code);
    if (/paused/i.test(String(error))) return fail('profile-paused');
    if (/capacity/i.test(String(error))) return fail('capacity-blocked');
    if (/conflict/i.test(String(error))) return fail('conflict');
    if (/identity invalid|write commands are disabled/i.test(String(error))) {
      return fail('authorization-missing');
    }
    return fail('storage-inconsistent');
  }
}
