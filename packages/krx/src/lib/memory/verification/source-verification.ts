import { canonicalSet } from '../storage/canonical-json.js';
import { readStorageBody } from '../storage/check/storage-check.js';
import type { SqliteConnection } from '../storage/driver/contracts.js';
import { documentContentDigest, parseBodyDocument } from '../storage/memory-digest.js';
import type { MemoryNamespace } from '../storage/memory-identity.js';
import { metadataWithSources, readDocumentRow } from '../storage/storage-rows.js';
import {
  type AnchorIssue,
  computeSourceAnchors,
  type SourceAnchorBudget,
} from './source-anchors.js';
import {
  anchorRefs,
  recordMatchesIdentity,
  type SourceAnchor,
  type SourceVerificationRecord,
  type VerificationState,
} from './verification-record.js';

/**
 * Source verification engine (WP4, design §3.4). Reverification order: exact
 * workspace binding match → recomputed contentDigest (WP1 frozen) → exact
 * sourceRefs/anchors set match → recomputed external observedDigest. Any drift
 * invalidates `fresh` and produces a review candidate; nothing is auto-judged
 * wrong, deleted or rewritten.
 */
export interface VerificationIdentity {
  projectId: string | null;
  workspaceId: string | null;
}

const sourceReviewReasons = [
  'workspace-changed',
  'content-changed',
  'source-refs-changed',
  'source-changed',
  'source-missing',
  'source-unreadable',
  'source-out-of-bounds',
  'source-not-regular',
  'source-no-workspace',
  'source-budget-exhausted',
  'content-unreadable',
  'storage-inconsistent',
] as const;
type SourceReviewReason = (typeof sourceReviewReasons)[number];

export interface VerificationAssessment {
  state: VerificationState;
  reasonCode: string;
  /** True when an existing fresh verification must be invalidated. */
  drift: boolean;
  anchors: SourceAnchor[];
  issues: AnchorIssue[];
  contentDigest: string | null;
  /** External bytes observed while computing anchors (budget accounting). */
  bytesRead: number;
}

export interface SourceReviewCandidate {
  memoryId: string;
  namespace: MemoryNamespace;
  reasonCode: string;
  state: VerificationState;
  evidence: string[];
}

export interface VerificationInput {
  stateRoot: string;
  root: string;
  db: SqliteConnection;
  memoryId: string;
  namespace: MemoryNamespace;
  identity: VerificationIdentity;
  projectRoot: string | null;
  record: SourceVerificationRecord | null;
  budget?: Partial<SourceAnchorBudget>;
}

function assess(input: VerificationInput): VerificationAssessment {
  const { root, db, memoryId, identity, projectRoot, record } = input;
  const row = readDocumentRow(db, memoryId);
  if (!row) throw new Error(`Unknown memory document: ${memoryId}`);
  const metadata = metadataWithSources(db, row);
  let currentDigest: string;
  try {
    const content = readStorageBody(root, row.body_path);
    const parsed = parseBodyDocument(content, `Memory body ${row.body_path}`);
    if (parsed.memoryId !== row.memory_id) {
      return inconclusive('storage-inconsistent', null);
    }
    currentDigest = documentContentDigest(metadata, parsed.body);
  } catch {
    return inconclusive('content-unreadable', null);
  }
  if (currentDigest !== row.content_digest) {
    return inconclusive('storage-inconsistent', currentDigest);
  }
  if (metadata.sourceRefs.length === 0) {
    return {
      state: 'unverified',
      reasonCode: 'no-anchors',
      drift: false,
      anchors: [],
      issues: [],
      contentDigest: currentDigest,
      bytesRead: 0,
    };
  }
  // Reverification order is workspace → content/refs → observedDigest. Cheap
  // identity checks run first so combined drift classifies by its root cause
  // and never spends the external-read budget on an already-invalid record.
  if (record) {
    if (!recordMatchesIdentity(record, identity)) {
      return drifted(
        'unverified',
        'workspace-changed',
        { anchors: [], bytesRead: 0 },
        currentDigest,
      );
    }
    // The more specific source-set drift is classified before generic content
    // drift, because sourceRefs changes also change contentDigest.
    if (canonicalSet(metadata.sourceRefs).join('\u0000') !== anchorRefs(record).join('\u0000')) {
      return drifted('stale', 'source-refs-changed', { anchors: [], bytesRead: 0 }, currentDigest);
    }
    if (currentDigest !== record.contentDigest) {
      return drifted('stale', 'content-changed', { anchors: [], bytesRead: 0 }, currentDigest);
    }
  }
  const computation = computeSourceAnchors(projectRoot, metadata.sourceRefs, input.budget);
  if (computation.issues.length > 0) {
    const reasonCode = computation.issues[0]?.reasonCode ?? 'source-unreadable';
    return {
      state: record?.state === 'fresh' ? 'stale' : 'inconclusive',
      reasonCode,
      drift: record?.state === 'fresh',
      anchors: computation.anchors,
      issues: computation.issues,
      contentDigest: currentDigest,
      bytesRead: computation.bytesRead,
    };
  }
  if (!record) {
    return {
      state: 'unverified',
      reasonCode: 'no-verification-record',
      drift: false,
      anchors: computation.anchors,
      issues: [],
      contentDigest: currentDigest,
      bytesRead: computation.bytesRead,
    };
  }
  const currentByRef = new Map(computation.anchors.map((anchor) => [anchor.ref, anchor]));
  for (const anchor of record.anchors) {
    if (currentByRef.get(anchor.ref)?.observedDigest !== anchor.observedDigest) {
      return drifted('stale', 'source-changed', computation, currentDigest);
    }
  }
  return {
    state: 'fresh',
    reasonCode: 'verified',
    drift: false,
    anchors: computation.anchors,
    issues: [],
    contentDigest: currentDigest,
    bytesRead: computation.bytesRead,
  };
}

function inconclusive(reasonCode: string, contentDigest: string | null): VerificationAssessment {
  return {
    state: 'inconclusive',
    reasonCode,
    drift: false,
    anchors: [],
    issues: [],
    contentDigest,
    bytesRead: 0,
  };
}

function drifted(
  state: VerificationState,
  reasonCode: SourceReviewReason,
  computation: { anchors: SourceAnchor[]; bytesRead: number },
  contentDigest: string,
): VerificationAssessment {
  return {
    state,
    reasonCode,
    drift: true,
    anchors: computation.anchors,
    issues: [],
    contentDigest,
    bytesRead: computation.bytesRead,
  };
}

/** Read-only assessment; never persists records or touches documents. */
export function assessDocumentVerification(input: VerificationInput): VerificationAssessment {
  return assess(input);
}
