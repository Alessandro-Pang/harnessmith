import { verifyRuntimeIdentity } from '../../../runtime.js';
import type { Runtime } from '../../../types.js';
import {
  type CandidateDiscoveryEvent,
  discoverMemoryCandidates,
  type MemoryCandidate,
} from '../input/memory-candidate-discovery.js';
import { evaluateCaptureEligibility } from '../input/memory-capture-eligibility.js';
import { detectStorageLayout } from '../storage/storage-layout.js';
import { resolveStorageScope, withStorageTransaction } from '../storage/storage-transaction.js';
import {
  appendCaptureEvents,
  type CaptureEvent,
  type CaptureEventOutcome,
  newCaptureEventId,
  newCaptureRunId,
  readCaptureEventWindow,
} from './capture-events.js';
import { projectCaptureEvents } from './capture-projection.js';
import {
  candidateSemanticDigest,
  candidateTarget,
  eligibilityInputFor,
  existingMatchFor,
  mappedReason,
} from './capture-stage.js';
import { reconcileProfileCandidate, writeCandidateRecord } from './capture-writer.js';

/**
 * Fixed capture path (WP2 T02-04/05, design §4.3.2):
 *
 * ```text
 * structured turn facts → discovery → eligibility → typed writer/proposal
 *   → minimal check → bounded capture event
 * ```
 *
 * Self-reported origin/authorized/source/highValue are audit hints only; the
 * pipeline recomputes authorization from the runtime identity, secrets from
 * the scanner, duplicates from the store, and value from the candidate. The
 * enforced guarantee covers this code path only (Agent-guided, not a Host hook).
 */
export interface CapturePipelineInput {
  events: CandidateDiscoveryEvent[];
  taskReadOnly?: boolean;
  /** Audit-only self reports; never grant permission or verified status. */
  origin?: string;
  authorized?: boolean;
  source?: string;
  highValue?: boolean;
}

interface CaptureCandidateResult {
  kind: MemoryCandidate['kind'];
  key?: string;
  candidateDigest?: string;
  outcome: CaptureEventOutcome;
  reasonCode: string;
  memoryId?: string;
}

export interface CapturePipelineResult {
  version: 2;
  runId: string;
  storageState: string;
  candidates: CaptureCandidateResult[];
  eventsPersisted: boolean;
  eventsReasonCode?: 'capture-diagnostics-unavailable';
}

function storageStateFor(runtime: Runtime, scopeInput: string): string {
  try {
    const scope = resolveStorageScope(runtime, scopeInput);
    const layout = detectStorageLayout(scope.root);
    if (layout === 'managed') return 'managed';
    if (layout === 'legacy') return 'unsupported-schema';
    if (layout === 'occupied') return 'layout-occupied';
    return 'uninitialized';
  } catch {
    return 'uninitialized';
  }
}

export function runCapturePipeline(
  runtime: Runtime,
  scopeInput: string,
  input: CapturePipelineInput,
): CapturePipelineResult {
  const runId = newCaptureRunId();
  const now = new Date().toISOString();
  const storageState = storageStateFor(runtime, scopeInput);
  const discovered = input.events.flatMap((event) => discoverMemoryCandidates(event));
  const events: CaptureEvent[] = [];
  const results: CaptureCandidateResult[] = [];
  const authorized = verifyRuntimeIdentity(runtime).valid;

  const pushEvent = (
    outcome: CaptureEventOutcome,
    reasonCode: string,
    candidate?: MemoryCandidate,
    memoryId?: string,
    namespace?: string,
  ) => {
    events.push({
      schemaVersion: 2,
      eventId: newCaptureEventId(),
      runId,
      at: now,
      ...(namespace === undefined ? {} : { namespace }),
      ...(candidate === undefined ? {} : { candidateKind: candidate.kind }),
      ...(candidate?.sourceDigest === undefined ? {} : { candidateDigest: candidate.sourceDigest }),
      outcome,
      reasonCode,
      ...(memoryId === undefined ? {} : { memoryId }),
    });
  };

  if (discovered.length === 0) pushEvent('discovered', 'no-candidate');
  for (const candidate of discovered) {
    pushEvent('discovered', candidate.reasonCode, candidate, undefined, candidate.namespace);
  }

  for (const candidate of discovered) {
    const result = captureOneCandidate(runtime, scopeInput, input, candidate, authorized, now);
    results.push(result);
    pushEvent(result.outcome, result.reasonCode, candidate, result.memoryId, candidate.namespace);
  }

  const appended = appendCaptureEvents(runtime.stateRoot, events);
  if (storageState === 'managed') {
    try {
      const window = readCaptureEventWindow(runtime.stateRoot);
      withStorageTransaction(runtime, scopeInput, ({ db }) => {
        projectCaptureEvents(db, window.entries);
      });
    } catch {
      // The device event stream stays authoritative when the projection fails.
    }
  }
  return {
    version: 2,
    runId,
    storageState,
    candidates: results,
    eventsPersisted: appended.persisted,
    ...(appended.reasonCode === undefined ? {} : { eventsReasonCode: appended.reasonCode }),
  };
}

function captureOneCandidate(
  runtime: Runtime,
  scopeInput: string,
  input: CapturePipelineInput,
  candidate: MemoryCandidate,
  authorized: boolean,
  now: string,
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
    );
    return {
      ...base,
      outcome: written.isProposal ? 'proposed' : 'written',
      reasonCode: written.isProposal ? 'typed-proposal-recorded' : 'typed-create-ready',
      memoryId: written.memoryId,
    };
  } catch (error) {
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
