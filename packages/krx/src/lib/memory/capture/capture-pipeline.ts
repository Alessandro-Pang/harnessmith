import { verifyRuntimeIdentity } from '../../../runtime.js';
import type { Runtime } from '../../../types.js';
import {
  type CandidateDiscoveryEvent,
  discoverMemoryCandidates,
  type MemoryCandidate,
} from '../input/memory-candidate-discovery.js';
import { detectStorageLayout } from '../storage/storage-layout.js';
import { resolveStorageScope, withStorageTransaction } from '../storage/storage-transaction.js';
import type { FaultInjector } from '../storage/write/write-journal.js';
import { type CaptureCandidateResult, captureOneCandidate } from './capture-candidate.js';
import {
  appendCaptureEvents,
  type CaptureEvent,
  type CaptureEventOutcome,
  newCaptureEventId,
  newCaptureRunId,
  readCaptureEventWindow,
} from './capture-events.js';
import { projectCaptureEvents } from './capture-projection.js';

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

export interface CapturePipelineResult {
  version: 2;
  runId: string;
  storageState: string;
  candidates: CaptureCandidateResult[];
  eventsPersisted: boolean;
  eventsReasonCode?: 'capture-diagnostics-unavailable';
}

/** Fault injection seam for crash-gap tests; production callers omit it. */
export type CapturePipelineFault = FaultInjector;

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
  { fault }: { fault?: CapturePipelineFault } = {},
): CapturePipelineResult {
  const runId = newCaptureRunId();
  const now = new Date().toISOString();
  const storageState = storageStateFor(runtime, scopeInput);
  const discovered = input.events.flatMap((event) => discoverMemoryCandidates(event));
  const discoveryEvents: CaptureEvent[] = [];
  const outcomeEvents: CaptureEvent[] = [];
  const results: CaptureCandidateResult[] = [];
  const authorized = verifyRuntimeIdentity(runtime).valid;

  const pushEvent = (
    target: CaptureEvent[],
    outcome: CaptureEventOutcome,
    reasonCode: string,
    candidate?: MemoryCandidate,
    memoryId?: string,
    namespace?: string,
  ) => {
    target.push({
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

  if (discovered.length === 0) pushEvent(discoveryEvents, 'discovered', 'no-candidate');
  for (const candidate of discovered) {
    pushEvent(
      discoveryEvents,
      'discovered',
      candidate.reasonCode,
      candidate,
      undefined,
      candidate.namespace,
    );
  }
  // Discovery is persisted before any writer runs: a crash mid-write must
  // still leave the discovery audit trail on disk (design §4.3.2).
  const discoveryAppend = appendCaptureEvents(runtime.stateRoot, discoveryEvents);

  for (const candidate of discovered) {
    const result = captureOneCandidate(
      runtime,
      scopeInput,
      input,
      candidate,
      authorized,
      now,
      fault,
    );
    results.push(result);
    pushEvent(
      outcomeEvents,
      result.outcome,
      result.reasonCode,
      candidate,
      result.memoryId,
      candidate.namespace,
    );
  }

  const outcomeAppend = appendCaptureEvents(runtime.stateRoot, outcomeEvents);
  const appended = {
    persisted: discoveryAppend.persisted && outcomeAppend.persisted,
    reasonCode: discoveryAppend.reasonCode ?? outcomeAppend.reasonCode,
  };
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
