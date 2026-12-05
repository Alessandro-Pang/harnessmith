import { containsHighConfidenceSecretInValue } from '../../security/secret-hygiene.js';
import {
  type CandidateDiscoveryEvent,
  discoverMemoryCandidates,
  type MemoryCandidate,
} from '../input/memory-candidate-discovery.js';
import type { CaptureEnvelope } from '../input/memory-capture-envelope.js';
import { parseCaptureEnvelope } from '../input/memory-capture-envelope-parse.js';
import { normalizedText } from '../input/memory-discovery-signals.js';
import { sha256Text } from '../storage/canonical-json.js';
import type { CaptureCandidateResult } from './capture-candidate.js';

/**
 * Fail-closed secret gate for the fixed capture path. Raw events/envelopes are
 * deep-scanned for high-confidence secret material BEFORE any candidate discovery
 * or persistence. When any raw input is secret-bearing the whole run is blocked:
 * every candidate reports `failed`/`secret-detected`, no eligibility/writer runs,
 * and a secret-bearing unit that would discover zero candidates still produces a
 * structured failed result (the no-candidate bypass is closed). Discovery is used
 * only to label the blocked report and is guarded so malformed secret input fails
 * closed instead of throwing. Clean payloads return an empty list and keep the
 * normal discovery → eligibility → writer path untouched.
 */
export interface SecretGateInput {
  events: readonly CandidateDiscoveryEvent[];
  envelopes?: readonly CaptureEnvelope[] | undefined;
}

export interface SecretBlockedEntry {
  result: CaptureCandidateResult;
  namespace?: 'global' | 'project';
}

interface BlockedIdentity {
  kind: MemoryCandidate['kind'];
  key?: string;
  sourceDigest?: string;
  namespace?: 'global' | 'project';
}

const candidateKinds: ReadonlySet<string> = new Set(['input', 'profile', 'finding', 'experience']);

function entry(identity: BlockedIdentity): SecretBlockedEntry {
  return {
    result: {
      kind: identity.kind,
      ...(identity.key === undefined ? {} : { key: identity.key }),
      ...(identity.sourceDigest === undefined ? {} : { candidateDigest: identity.sourceDigest }),
      outcome: 'failed',
      reasonCode: 'secret-detected',
    },
    ...(identity.namespace === undefined ? {} : { namespace: identity.namespace }),
  };
}

function fromCandidate(candidate: MemoryCandidate): SecretBlockedEntry {
  return entry({
    kind: candidate.kind,
    ...(candidate.key === undefined ? {} : { key: candidate.key }),
    ...(candidate.sourceDigest === undefined ? {} : { sourceDigest: candidate.sourceDigest }),
    ...(candidate.namespace === undefined ? {} : { namespace: candidate.namespace }),
  });
}

/** Synthesized identity for a secret-bearing event that discovers no candidate. */
function eventIdentity(event: CandidateDiscoveryEvent): BlockedIdentity {
  const structured = event.structured;
  const text = normalizedText(structured ? structured.conclusion : event.text);
  return {
    kind: structured?.kind ?? 'input',
    ...(text ? { sourceDigest: sha256Text(text) } : {}),
  };
}

/** Defensive identity for a secret-bearing envelope whose candidate cannot parse. */
function envelopeIdentity(envelope: CaptureEnvelope): BlockedIdentity {
  const candidate = envelope.candidate as Partial<MemoryCandidate> | undefined;
  const kind = candidateKinds.has(String(candidate?.kind))
    ? (candidate?.kind as MemoryCandidate['kind'])
    : 'input';
  const text = typeof candidate?.text === 'string' ? candidate.text : '';
  return {
    kind,
    ...(typeof candidate?.key === 'string' ? { key: candidate.key } : {}),
    ...(text ? { sourceDigest: sha256Text(text) } : {}),
    ...(candidate?.namespace === 'global' || candidate?.namespace === 'project'
      ? { namespace: candidate.namespace }
      : {}),
  };
}

/**
 * Returns one `failed`/`secret-detected` entry per blocked candidate when any raw
 * event/envelope carries secret material; otherwise an empty list. Secret flags
 * are computed before any discovery. No durable state is read or written here.
 */
export function secretBlockedEntries(input: SecretGateInput): SecretBlockedEntry[] {
  // Honor the pre-projection raw-input verdict first: a secret in a field the
  // event projection dropped (e.g. metadata.token) is invisible to a scan of
  // the projected event, so the parser's raw SecretDetected flag must block too.
  const eventSecrets = (input.events ?? []).map(
    (event) => event.rawSecretDetected === true || containsHighConfidenceSecretInValue(event),
  );
  const envelopes = input.envelopes ?? [];
  const envelopeSecrets = envelopes.map((envelope) =>
    containsHighConfidenceSecretInValue(envelope),
  );
  if (!eventSecrets.includes(true) && !envelopeSecrets.includes(true)) return [];

  const entries: SecretBlockedEntry[] = [];
  (input.events ?? []).forEach((event, index) => {
    let candidates: MemoryCandidate[] = [];
    try {
      candidates = discoverMemoryCandidates(event);
    } catch {
      candidates = [];
    }
    for (const candidate of candidates) entries.push(fromCandidate(candidate));
    if (eventSecrets[index] && candidates.length === 0) entries.push(entry(eventIdentity(event)));
  });
  envelopes.forEach((envelope, index) => {
    let candidate: MemoryCandidate | undefined;
    try {
      candidate = parseCaptureEnvelope(envelope).candidate;
    } catch {
      candidate = undefined;
    }
    if (candidate) entries.push(fromCandidate(candidate));
    else if (envelopeSecrets[index]) entries.push(entry(envelopeIdentity(envelope)));
  });
  return entries;
}
