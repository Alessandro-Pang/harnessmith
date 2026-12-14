import {
  type CandidateDiscoveryEvent,
  discoverMemoryCandidates,
  type MemoryCandidate,
} from '../input/memory-candidate-discovery.js';
import type { CaptureEnvelope } from '../input/memory-capture-envelope.js';
import { parseCaptureEnvelope } from '../input/memory-capture-envelope-parse.js';
import { canonicalJsonString } from '../storage/canonical-json.js';

/**
 * An envelope is a transport contract, not an authority. The classification it
 * carries (kind, purpose, retention, evidence, confidence, key, workstream)
 * decides the typed writer and the verified-source verdict, so a hand-written
 * envelope must never be able to claim a classification its text does not
 * support — for example a global profile dimension from arbitrary text.
 *
 * The candidate is therefore re-derived from the same deterministic discovery
 * that produced it and must match exactly; anything else fails closed before
 * any eligibility or write step.
 */
export function revalidatedEnvelopeCandidate(envelope: CaptureEnvelope): MemoryCandidate {
  const claimed = parseCaptureEnvelope(envelope).candidate;
  const rediscovered = discoverMemoryCandidates(eventFor(claimed));
  const match = rediscovered.find((candidate) => comparable(candidate) === comparable(claimed));
  if (!match) {
    throw new Error(
      'Capture envelope candidate is not reproducible from discovery; envelopes must carry an unmodified discover-candidates candidate',
    );
  }
  return match;
}

function comparable(candidate: MemoryCandidate): string {
  const defined = Object.entries(candidate).filter(([, value]) => value !== undefined);
  return canonicalJsonString(Object.fromEntries(defined));
}

function eventFor(candidate: MemoryCandidate): CandidateDiscoveryEvent {
  const structured = structuredFactFor(candidate);
  return {
    source: candidate.source,
    text: candidate.text,
    ...(candidate.workstream === undefined ? {} : { taskId: candidate.workstream }),
    ...(structured === undefined ? {} : { structured }),
  };
}

function structuredFactFor(candidate: MemoryCandidate): CandidateDiscoveryEvent['structured'] {
  if (candidate.kind !== 'finding' && candidate.kind !== 'experience') return undefined;
  const details = candidate.details;
  const evidence = candidate.structuredEvidence ?? details?.evidence;
  const sourceRefs = candidate.structuredSourceRefs ?? details?.sourceRefs;
  if (evidence === undefined || sourceRefs === undefined) return undefined;
  return {
    kind: candidate.kind,
    conclusion: candidate.text,
    ...(details?.rationale === undefined ? {} : { rationale: details.rationale }),
    ...(details?.application === undefined ? {} : { application: details.application }),
    evidence: [...evidence],
    sourceRefs: [...sourceRefs],
  };
}
