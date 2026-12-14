import { verifyRuntimeIdentity } from '../../../runtime.js';
import type { Runtime } from '../../../types.js';
import {
  type CandidateDiscoveryEvent,
  discoverMemoryCandidates,
  type MemoryCandidate,
} from '../input/memory-candidate-discovery.js';
import type { CaptureEnvelope } from '../input/memory-capture-envelope.js';
import { parseCaptureEnvelope } from '../input/memory-capture-envelope-parse.js';
import type { MemoryScopeOptions } from '../project/memory-scope.js';
import { resolveStorageScope, withStorageTransaction } from '../storage/storage-transaction.js';
import type { FaultInjector } from '../storage/write/write-journal.js';
import { type CaptureCandidateResult, captureOneCandidate } from './capture-candidate.js';
import { revalidatedEnvelopeCandidate } from './capture-envelope-revalidation.js';
import {
  appendCaptureEvents,
  type CaptureAppendResult,
  type CaptureEvent,
  newCaptureRunId,
  readCaptureEventWindow,
} from './capture-events.js';
import { captureEventPusher, recordSecretBlockedOutcomes } from './capture-pipeline-events.js';
import { projectCaptureEvents } from './capture-projection.js';
import { type SecretBlockedEntry, secretBlockedEntries } from './capture-secret-gate.js';
import { storageStateFor } from './capture-stage.js';

/**
 * Fixed capture path (WP2 T02-04/05, design §4.3.2):
 *
 * ```text
 * raw secret gate → structured turn facts → discovery → eligibility
 *   → typed writer/proposal → minimal check → bounded capture event
 * ```
 *
 * The raw secret gate runs first: secret-bearing events/envelopes fail closed
 * with failed/secret-detected before any discovery or durable write, even when
 * no candidate would be discovered. Discovery events are persisted before any
 * writer runs, so a crash mid-write still leaves the discovery audit trail on
 * disk.
 *
 * Self-reported origin/authorized/source/highValue are audit hints only; the
 * pipeline recomputes authorization from the runtime identity, secrets from
 * the scanner, duplicates from the store, and value from the candidate. The
 * enforced guarantee covers this code path only (Agent-guided, not a Host hook).
 */
export interface CapturePipelineInput {
  events: CandidateDiscoveryEvent[];
  /** Versioned envelopes from discover-candidates; identity stays continuous. */
  envelopes?: CaptureEnvelope[];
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

/** Scope flags plus the optional fault seam; production callers pass scope only. */
export type CapturePipelineOptions = MemoryScopeOptions & { fault?: CapturePipelineFault };

/**
 * Discovery for one run. A secret-bearing run never discovers. A malformed envelope
 * still aborts the run; a well-formed envelope whose classification discovery cannot
 * reproduce is untrusted input and becomes a failed candidate (non-zero exit) instead
 * of widening authority or killing the legitimate candidates in the same run.
 */
function discoverRunCandidates(
  input: CapturePipelineInput,
  secretEntries: readonly SecretBlockedEntry[],
  results: CaptureCandidateResult[],
  discoveryEvents: CaptureEvent[],
  outcomeEvents: CaptureEvent[],
  pushEvent: ReturnType<typeof captureEventPusher>,
): MemoryCandidate[] {
  if (secretEntries.length > 0) {
    recordSecretBlockedOutcomes(secretEntries, results, outcomeEvents, pushEvent);
    return [];
  }
  const discovered = input.events.flatMap((event) => discoverMemoryCandidates(event));
  for (const envelope of input.envelopes ?? []) {
    const claimed = parseCaptureEnvelope(envelope).candidate;
    try {
      discovered.push(revalidatedEnvelopeCandidate(envelope));
    } catch {
      results.push({
        kind: claimed.kind,
        ...(claimed.key === undefined ? {} : { key: claimed.key }),
        ...(claimed.sourceDigest === undefined ? {} : { candidateDigest: claimed.sourceDigest }),
        outcome: 'failed',
        reasonCode: 'envelope-not-reproducible',
      });
      pushEvent(
        outcomeEvents,
        'failed',
        'envelope-not-reproducible',
        claimed,
        undefined,
        claimed.namespace,
      );
    }
  }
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
  return discovered;
}

export function runCapturePipeline(
  runtime: Runtime,
  scopeInput: string | undefined,
  input: CapturePipelineInput,
  options: CapturePipelineOptions = {},
): CapturePipelineResult {
  const { fault, ...scopeOptions } = options;
  const runId = newCaptureRunId();
  const now = new Date().toISOString();
  const storageState = storageStateFor(runtime, scopeInput, scopeOptions);
  const discoveryEvents: CaptureEvent[] = [];
  const outcomeEvents: CaptureEvent[] = [];
  const results: CaptureCandidateResult[] = [];
  const authorized = verifyRuntimeIdentity(runtime).valid;
  // Attribute the run to the bound project it executed under so status can
  // isolate counters by scope. Global/unbound runs carry no projectId.
  let scopeProjectId: string | undefined;
  try {
    scopeProjectId = resolveStorageScope(runtime, scopeInput, scopeOptions).projectId ?? undefined;
  } catch {
    scopeProjectId = undefined;
  }

  const pushEvent = captureEventPusher(runId, now, scopeProjectId);

  // Fail-closed secret gate: raw events/envelopes are deep-scanned before any
  // candidate discovery or persistence. A secret-bearing run never reaches the
  // eligibility/writer path and reports failed/secret-detected for every
  // candidate, even when discovery would yield zero candidates.
  const secretEntries = secretBlockedEntries({
    events: input.events,
    envelopes: input.envelopes,
  });
  const discovered = discoverRunCandidates(
    input,
    secretEntries,
    results,
    discoveryEvents,
    outcomeEvents,
    pushEvent,
  );
  // Discovery is persisted before any writer runs: a crash mid-write must
  // still leave the discovery audit trail on disk (design §4.3.2).
  const discoveryAppend = appendCaptureEvents(runtime.stateRoot, discoveryEvents);

  if (secretEntries.length === 0) {
    for (const candidate of discovered) {
      const result = captureOneCandidate(
        runtime,
        scopeInput,
        input,
        candidate,
        authorized,
        now,
        scopeOptions,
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
  }

  return persistCaptureRun(runtime, scopeInput, scopeOptions, {
    runId,
    storageState,
    results,
    discoveryAppend,
    outcomeEvents,
  });
}

/** Append the sanitized outcome events, rebuild the disposable projection, report. */
function persistCaptureRun(
  runtime: Runtime,
  scopeInput: string | undefined,
  scopeOptions: MemoryScopeOptions,
  run: {
    runId: string;
    storageState: string;
    results: CaptureCandidateResult[];
    discoveryAppend: CaptureAppendResult;
    outcomeEvents: CaptureEvent[];
  },
): CapturePipelineResult {
  const outcomeAppend = appendCaptureEvents(runtime.stateRoot, run.outcomeEvents);
  const appended = {
    persisted: run.discoveryAppend.persisted && outcomeAppend.persisted,
    reasonCode: run.discoveryAppend.reasonCode ?? outcomeAppend.reasonCode,
  };
  if (run.storageState === 'managed') {
    try {
      const window = readCaptureEventWindow(runtime.stateRoot);
      withStorageTransaction(
        runtime,
        scopeInput,
        ({ db }) => {
          projectCaptureEvents(db, window.entries);
        },
        { scopeOptions },
      );
    } catch {
      // The device event stream stays authoritative when the projection fails.
    }
  }
  return {
    version: 2,
    runId: run.runId,
    storageState: run.storageState,
    candidates: run.results,
    eventsPersisted: appended.persisted,
    ...(appended.reasonCode === undefined ? {} : { eventsReasonCode: appended.reasonCode }),
  };
}
