import { canonicalSet } from '../storage/canonical-json.js';
import type { MemoryNamespace } from '../storage/memory-identity.js';
import type { DocumentRow } from '../storage/storage-rows.js';
import type { VerificationIdentity } from './source-verification.js';
import {
  recordMatchesIdentity,
  type SourceVerificationRecord,
  type VerificationState,
} from './verification-record.js';
import { readVerificationRecord, writeVerificationRecord } from './verification-store.js';

/**
 * Read-only verification annotation and independent-source corroboration
 * (WP4 T04-02/T04-03). Annotation is cheap and never reads external sources;
 * bounded maintenance owns external drift detection.
 */
export interface EffectiveVerification {
  state: VerificationState;
  reasonCode: string;
}

/**
 * Cheap read-only annotation for search/bootstrap: no external source reads.
 * External drift is detected by bounded maintenance, not by every query.
 */
export function effectiveVerificationState(
  stateRoot: string,
  namespace: MemoryNamespace,
  row: DocumentRow,
  identity: VerificationIdentity,
): EffectiveVerification {
  let record: SourceVerificationRecord | null;
  try {
    record = readVerificationRecord(stateRoot, namespace, row.memory_id);
  } catch {
    return { state: 'inconclusive', reasonCode: 'verification-record-unreadable' };
  }
  if (!record) return { state: 'unverified', reasonCode: 'no-verification-record' };
  if (!recordMatchesIdentity(record, identity)) {
    return { state: 'unverified', reasonCode: 'workspace-changed' };
  }
  if (record.contentDigest !== row.content_digest) {
    return { state: 'stale', reasonCode: 'content-changed' };
  }
  return { state: record.state, reasonCode: record.reasonCode ?? 'verified' };
}

export interface CorroborationAttestation {
  /** Independent source identity; repeated retellings never add proof count. */
  source: string;
  /** Session the attestation was observed in (audit only). */
  session: string;
}

/** Pure corroboration accumulation: dedupe by independent source identity. */
export function addCorroboration(
  record: SourceVerificationRecord,
  attestation: CorroborationAttestation,
): SourceVerificationRecord {
  if (!attestation.source.trim() || !attestation.session.trim()) {
    throw new Error('Corroboration requires a non-empty source and session');
  }
  return {
    ...record,
    corroboratedBy: canonicalSet([...(record.corroboratedBy ?? []), attestation.source]),
  };
}

/** Persist independent-source corroboration on an existing verification record. */
export function corroborateDocumentSources(
  stateRoot: string,
  namespace: MemoryNamespace,
  memoryId: string,
  attestation: CorroborationAttestation,
): { record: SourceVerificationRecord; independentSources: number } {
  const record = readVerificationRecord(stateRoot, namespace, memoryId);
  if (!record) {
    throw new Error(
      'Corroboration requires an existing verification record; verify the document first',
    );
  }
  const next = addCorroboration(record, attestation);
  writeVerificationRecord(stateRoot, namespace, next);
  return { record: next, independentSources: next.corroboratedBy?.length ?? 0 };
}
