import {
  assessDocumentVerification,
  type SourceReviewCandidate,
  type VerificationAssessment,
  type VerificationInput,
} from './source-verification.js';
import {
  type SourceAnchor,
  type SourceVerificationRecord,
  verificationEvidenceRef,
} from './verification-record.js';
import { writeVerificationRecord } from './verification-store.js';

/**
 * Explicit verification operations (WP4, design §3.4). `verify` checks the
 * frozen flow and invalidates drift in place; `reanchor` is the manual
 * re-verification path back to fresh after review. Neither ever judges a
 * document wrong, deletes it or rewrites it.
 */
export interface VerificationOutcome {
  /** Null when no valid record could be established (e.g. unreadable content). */
  record: SourceVerificationRecord | null;
  assessment: VerificationAssessment;
  candidate: SourceReviewCandidate | null;
}

function baseRecord(
  input: VerificationInput,
  contentDigest: string,
  anchors: SourceAnchor[],
): SourceVerificationRecord {
  return {
    schemaVersion: 1,
    memoryId: input.memoryId,
    contentDigest,
    projectId: input.identity.projectId,
    workspaceId: input.identity.workspaceId,
    anchors,
    state: 'unverified',
    verifiedAt: null,
    evidenceRef: verificationEvidenceRef(input.namespace, input.memoryId),
    ...(input.record?.corroboratedBy ? { corroboratedBy: input.record.corroboratedBy } : {}),
  };
}

function reviewCandidate(
  input: VerificationInput,
  assessment: VerificationAssessment,
): SourceReviewCandidate | null {
  const reportable =
    assessment.drift ||
    assessment.issues.length > 0 ||
    assessment.reasonCode === 'content-unreadable' ||
    assessment.reasonCode === 'storage-inconsistent';
  if (!reportable) return null;
  return {
    memoryId: input.memoryId,
    namespace: input.namespace,
    reasonCode: assessment.reasonCode,
    state: assessment.state,
    evidence: [
      `state:${assessment.state}`,
      ...assessment.issues.map((issue) => `${issue.reasonCode}:${issue.ref}`),
    ],
  };
}

/**
 * Explicit verification check. All-match establishes/refreshes `fresh`; any
 * drift invalidates the old verification, keeps the previously verified
 * version for audit and emits a review candidate. Issues never auto-delete.
 */
export function verifyDocumentSources(input: VerificationInput, now: string): VerificationOutcome {
  const assessment = assessDocumentVerification(input);
  const { record } = input;
  let next: SourceVerificationRecord | null;
  if (assessment.state === 'fresh' || assessment.reasonCode === 'no-verification-record') {
    next = {
      ...baseRecord(input, assessment.contentDigest ?? '', assessment.anchors),
      state: 'fresh',
      verifiedAt: now,
      reasonCode: 'verified',
    };
  } else if (assessment.reasonCode === 'no-anchors') {
    next = {
      ...baseRecord(input, assessment.contentDigest ?? '', []),
      state: 'unverified',
      reasonCode: 'no-anchors',
    };
  } else if (record) {
    // Keep the verified version (identity, digest, anchors) as audit history.
    next = {
      ...record,
      state: assessment.state,
      verifiedAt: null,
      reasonCode: assessment.reasonCode,
    };
  } else {
    // Issues without a prior record: absence already means unverified. Never
    // persist partial anchors — they would fake source-refs drift later.
    next = null;
  }
  if (next) writeVerificationRecord(input.stateRoot, input.namespace, next);
  return { record: next, assessment, candidate: reviewCandidate(input, assessment) };
}

/**
 * Manual re-verification after review: re-anchors to the current content and
 * sources. Only succeeds as fresh when every anchor is observable; issues stay
 * inconclusive and never rewrite the document.
 */
export function reanchorDocumentSources(
  input: VerificationInput,
  now: string,
): VerificationOutcome {
  const assessment = assessDocumentVerification({ ...input, record: null });
  let next: SourceVerificationRecord | null;
  if (assessment.reasonCode === 'no-anchors') {
    next = {
      ...baseRecord(input, assessment.contentDigest ?? '', []),
      state: 'unverified',
      reasonCode: 'no-anchors',
    };
  } else if (assessment.contentDigest === null || assessment.issues.length > 0) {
    // Unreadable content or unobservable sources: nothing valid to re-anchor.
    next = null;
  } else {
    next = {
      ...baseRecord(input, assessment.contentDigest, assessment.anchors),
      state: 'fresh',
      verifiedAt: now,
      reasonCode: 'verified',
    };
  }
  if (next) writeVerificationRecord(input.stateRoot, input.namespace, next);
  return { record: next, assessment, candidate: null };
}
