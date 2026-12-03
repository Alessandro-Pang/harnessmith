import type { Runtime } from '../../../types.js';
import type { MemoryCandidate } from '../input/memory-candidate-discovery.js';
import { evaluateCaptureEligibility } from '../input/memory-capture-eligibility.js';
import type { MemoryScopeOptions } from '../project/memory-scope.js';
import { SimulatedCrashError } from '../storage/write/write-journal.js';
import type { CaptureEventOutcome } from './capture-events.js';
import type { CapturePipelineFault, CapturePipelineInput } from './capture-pipeline.js';
import {
  candidateSemanticDigest,
  candidateTarget,
  eligibilityInputFor,
  existingMatchFor,
  mappedReason,
  resolveProfileTargetKey,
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

/**
 * One candidate through the fixed capture path: scope/target resolution,
 * duplicate lookup, mechanical eligibility, then the typed writer/proposal.
 * Self-reported input fields stay audit-only; failures map to stable reason
 * codes instead of throwing out of the pipeline. Simulated crashes propagate
 * so crash-gap tests can prove the discovery audit trail survives a mid-write
 * failure.
 */
export function captureOneCandidate(
  runtime: Runtime,
  scopeInput: string | undefined,
  input: CapturePipelineInput,
  candidate: MemoryCandidate,
  authorized: boolean,
  now: string,
  scopeOptions: MemoryScopeOptions,
  fault?: CapturePipelineFault,
): CaptureCandidateResult {
  // Resolve the stable profile key first so an existing conclusion-first updates in place.
  candidate = resolveProfileTargetKey(runtime, candidate);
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
    const { scope, rootInitialized } = candidateTarget(
      runtime,
      scopeInput,
      candidate,
      scopeOptions,
    );
    const semanticDigest = candidateSemanticDigest(candidate);
    const match = existingMatchFor(
      runtime,
      scopeInput,
      candidate,
      scope,
      rootInitialized,
      semanticDigest,
      scopeOptions,
    );
    const eligibility = evaluateCaptureEligibility(
      eligibilityInputFor(candidate, input, authorized, rootInitialized, match.kind),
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
      match,
      scopeOptions,
      fault,
    );
    if (written.action === 'unchanged') {
      return { ...base, outcome: 'unchanged', reasonCode: 'no-new-information' };
    }
    if (match.kind === 'source-update') {
      return {
        ...base,
        outcome: 'written',
        reasonCode: 'typed-source-update-ready',
        memoryId: written.memoryId,
      };
    }
    return {
      ...base,
      outcome: written.isProposal ? 'proposed' : 'written',
      reasonCode: written.isProposal ? 'typed-proposal-recorded' : 'typed-create-ready',
      memoryId: written.memoryId,
    };
  } catch (error) {
    if (error instanceof SimulatedCrashError) throw error;
    return fail(captureFailureReason(error));
  }
}

/** Map writer/storage failures to stable reason codes instead of throwing. */
function captureFailureReason(error: unknown): string {
  const code = (error as { code?: string }).code;
  if (typeof code === 'string') return code;
  if (/paused/i.test(String(error))) return 'profile-paused';
  if (/capacity/i.test(String(error))) return 'capacity-blocked';
  if (/conflict/i.test(String(error))) return 'conflict';
  if (/identity invalid|write commands are disabled/i.test(String(error))) {
    return 'authorization-missing';
  }
  return 'storage-inconsistent';
}
