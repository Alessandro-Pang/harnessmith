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
import { secretBlockedEntries } from './capture-secret-gate.js';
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
 * no candidate would be discovered.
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

export function runCapturePipeline(
  runtime: Runtime,
  scopeInput: string | undefined,
  input: CapturePipelineInput,
  scopeOptions: MemoryScopeOptions = {},
): CapturePipelineResult {
  const runId = newCaptureRunId();
  const now = new Date().toISOString();
  const storageState = storageStateFor(runtime, scopeInput, scopeOptions);
  const events: CaptureEvent[] = [];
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

  const pushEvent = (
    outcome: CaptureEventOutcome,
    reasonCode: string,
    candidate?: Pick<MemoryCandidate, 'kind' | 'sourceDigest'>,
    memoryId?: string,
    namespace?: string,
  ) => {
    events.push({
      schemaVersion: 2,
      eventId: newCaptureEventId(),
      runId,
      at: now,
      ...(namespace === undefined ? {} : { namespace }),
      ...(scopeProjectId === undefined ? {} : { projectId: scopeProjectId }),
      ...(candidate === undefined ? {} : { candidateKind: candidate.kind }),
      ...(candidate?.sourceDigest === undefined ? {} : { candidateDigest: candidate.sourceDigest }),
      outcome,
      reasonCode,
      ...(memoryId === undefined ? {} : { memoryId }),
    });
  };

  // Fail-closed secret gate: raw events/envelopes are deep-scanned before any
  // candidate discovery or persistence. A secret-bearing run never reaches the
  // eligibility/writer path and reports failed/secret-detected for every
  // candidate, even when discovery would yield zero candidates.
  const secretEntries = secretBlockedEntries({
    events: input.events,
    envelopes: input.envelopes,
  });
  if (secretEntries.length > 0) {
    for (const { result, namespace } of secretEntries) {
      results.push(result);
      pushEvent(
        'failed',
        'secret-detected',
        {
          kind: result.kind,
          ...(result.candidateDigest === undefined ? {} : { sourceDigest: result.candidateDigest }),
        },
        undefined,
        namespace,
      );
    }
  } else {
    const discovered = [
      ...input.events.flatMap((event) => discoverMemoryCandidates(event)),
      ...(input.envelopes ?? []).map((envelope) => parseCaptureEnvelope(envelope).candidate),
    ];
    if (discovered.length === 0) pushEvent('discovered', 'no-candidate');
    for (const candidate of discovered) {
      pushEvent('discovered', candidate.reasonCode, candidate, undefined, candidate.namespace);
    }
    for (const candidate of discovered) {
      const result = captureOneCandidate(
        runtime,
        scopeInput,
        input,
        candidate,
        authorized,
        now,
        scopeOptions,
      );
      results.push(result);
      pushEvent(result.outcome, result.reasonCode, candidate, result.memoryId, candidate.namespace);
    }
  }

  return persistCaptureRun(runtime, scopeInput, scopeOptions, {
    runId,
    storageState,
    results,
    events,
  });
}

/** Append the sanitized device events, rebuild the disposable projection, report. */
function persistCaptureRun(
  runtime: Runtime,
  scopeInput: string | undefined,
  scopeOptions: MemoryScopeOptions,
  run: {
    runId: string;
    storageState: string;
    results: CaptureCandidateResult[];
    events: CaptureEvent[];
  },
): CapturePipelineResult {
  const appended = appendCaptureEvents(runtime.stateRoot, run.events);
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
