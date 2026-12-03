import type { MemoryCandidate } from '../input/memory-candidate-discovery.js';
import type { CaptureCandidateResult } from './capture-candidate.js';
import {
  type CaptureEvent,
  type CaptureEventOutcome,
  newCaptureEventId,
} from './capture-events.js';
import type { SecretBlockedEntry } from './capture-secret-gate.js';

type CaptureEventPush = (
  target: CaptureEvent[],
  outcome: CaptureEventOutcome,
  reasonCode: string,
  candidate?: Pick<MemoryCandidate, 'kind' | 'sourceDigest'>,
  memoryId?: string,
  namespace?: string,
) => void;

/** Bind one run's identity so every event carries the same runId/at/projectId. */
export function captureEventPusher(
  runId: string,
  now: string,
  scopeProjectId: string | undefined,
): CaptureEventPush {
  return (target, outcome, reasonCode, candidate, memoryId, namespace) => {
    target.push({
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
}

/** Secret-bearing runs report every blocked entry; no discovery or writer runs. */
export function recordSecretBlockedOutcomes(
  entries: readonly SecretBlockedEntry[],
  results: CaptureCandidateResult[],
  outcomeEvents: CaptureEvent[],
  pushEvent: CaptureEventPush,
): void {
  for (const { result, namespace } of entries) {
    results.push(result);
    pushEvent(
      outcomeEvents,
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
}
