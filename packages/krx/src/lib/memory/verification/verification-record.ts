import { UnsupportedSchemaError } from '@kyrbis/shared/errors/unsupported-schema';
import {
  assertMemoryId,
  assertMemoryNamespace,
  type MemoryNamespace,
  namespaceId,
} from '../storage/memory-identity.js';

/**
 * Source verification schema 1 (WP4, design §3.4). The record is device-local
 * evidence: it is never exported, backed up or synced, and it must match the
 * current project binding exactly. `contentDigest` is the WP1 frozen document
 * digest — this module never redefines it.
 *
 * Anchor kinds:
 * - `file`: a workspace-relative source file; `observedDigest` is the digest of
 *   its safely bounded current content.
 * - `reference`: a non-file source pointer (session/commit/test/verifier/URL);
 *   `observedDigest` anchors the canonical reference identity itself because
 *   there is no re-readable local content.
 *
 * `reasonCode` and `corroboratedBy` are device-local maintenance annotations;
 * like the whole record they never leave this machine.
 */
const sourceVerificationSchemaVersion = 1 as const;

const sourceAnchorKinds = ['file', 'reference'] as const;
type SourceAnchorKind = (typeof sourceAnchorKinds)[number];

export interface SourceAnchor {
  kind: SourceAnchorKind;
  ref: string;
  observedDigest: string;
}

const verificationStates = ['fresh', 'unverified', 'inconclusive', 'stale'] as const;
export type VerificationState = (typeof verificationStates)[number];

export interface SourceVerificationRecord {
  schemaVersion: typeof sourceVerificationSchemaVersion;
  memoryId: string;
  contentDigest: string;
  /** Null only for the global root, which has no project binding. */
  projectId: string | null;
  workspaceId: string | null;
  anchors: SourceAnchor[];
  state: VerificationState;
  verifiedAt: string | null;
  evidenceRef: string;
  reasonCode?: string;
  /** Independent corroborating source identities; deduplicated, never sessions. */
  corroboratedBy?: string[];
}

const digestPattern = /^sha256:[a-f0-9]{64}$/;
const projectIdPattern = /^prj_[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const workspaceIdPattern = /^ws_[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;

function isAnchor(value: unknown): value is SourceAnchor {
  if (!value || typeof value !== 'object') return false;
  const anchor = value as Partial<SourceAnchor>;
  return (
    sourceAnchorKinds.includes(anchor.kind as SourceAnchorKind) &&
    typeof anchor.ref === 'string' &&
    anchor.ref.length > 0 &&
    typeof anchor.observedDigest === 'string' &&
    digestPattern.test(anchor.observedDigest)
  );
}

/** Structural fail-closed validation; unsupported versions are never migrated. */
export function assertVerificationRecord(
  value: unknown,
): asserts value is SourceVerificationRecord {
  if (!value || typeof value !== 'object') {
    throw new UnsupportedSchemaError(
      'Source verification',
      'missing-record',
      sourceVerificationSchemaVersion,
    );
  }
  const record = value as Partial<SourceVerificationRecord>;
  if (record.schemaVersion !== sourceVerificationSchemaVersion) {
    throw new UnsupportedSchemaError(
      'Source verification',
      record.schemaVersion ?? 'unknown',
      sourceVerificationSchemaVersion,
    );
  }
  assertMemoryId(record.memoryId);
  if (typeof record.contentDigest !== 'string' || !digestPattern.test(record.contentDigest)) {
    throw new Error('Source verification record has an invalid contentDigest');
  }
  const projectValid =
    record.projectId === null ||
    (typeof record.projectId === 'string' && projectIdPattern.test(record.projectId));
  const workspaceValid =
    record.workspaceId === null ||
    (typeof record.workspaceId === 'string' && workspaceIdPattern.test(record.workspaceId));
  if (
    !projectValid ||
    !workspaceValid ||
    (record.projectId === null) !== (record.workspaceId === null)
  ) {
    throw new Error('Source verification record has an invalid project/workspace identity');
  }
  if (!Array.isArray(record.anchors) || !record.anchors.every(isAnchor)) {
    throw new Error('Source verification record has invalid anchors');
  }
  const refs = record.anchors.map((anchor) => anchor.ref);
  if (new Set(refs).size !== refs.length) {
    throw new Error('Source verification record has duplicate anchor refs');
  }
  if (!verificationStates.includes(record.state as VerificationState)) {
    throw new Error(`Source verification record has an invalid state: ${String(record.state)}`);
  }
  if (record.state === 'fresh' && (record.verifiedAt === null || record.anchors.length === 0)) {
    throw new Error('A fresh verification record requires anchors and verifiedAt');
  }
  if (record.verifiedAt !== null && typeof record.verifiedAt !== 'string') {
    throw new Error('Source verification record has an invalid verifiedAt');
  }
  if (typeof record.evidenceRef !== 'string' || !record.evidenceRef.startsWith('evidence:')) {
    throw new Error('Source verification record has an invalid evidenceRef');
  }
  if (record.reasonCode !== undefined && typeof record.reasonCode !== 'string') {
    throw new Error('Source verification record has an invalid reasonCode');
  }
  if (
    record.corroboratedBy !== undefined &&
    (!Array.isArray(record.corroboratedBy) ||
      record.corroboratedBy.some((item) => typeof item !== 'string' || item.length === 0))
  ) {
    throw new Error('Source verification record has invalid corroboratedBy entries');
  }
}

/** Local evidence pointer; the record file itself is the device-local evidence. */
export function verificationEvidenceRef(namespace: MemoryNamespace, memoryId: string): string {
  assertMemoryNamespace(namespace);
  assertMemoryId(memoryId);
  return `evidence:memory-verification/${namespaceId(namespace)}/${memoryId}.json`;
}

export function anchorRefs(record: SourceVerificationRecord): string[] {
  return record.anchors.map((anchor) => anchor.ref).sort();
}

/** True when the record identity matches the current binding exactly. */
export function recordMatchesIdentity(
  record: SourceVerificationRecord,
  identity: { projectId: string | null; workspaceId: string | null },
): boolean {
  return record.projectId === identity.projectId && record.workspaceId === identity.workspaceId;
}
