import { UnsupportedSchemaError } from '@kyrbis/shared/errors/unsupported-schema';
import { canonicalJsonString, canonicalSet, sha256Text } from './canonical-json.js';
import {
  assertMemoryId,
  assertMemoryNamespace,
  type MemoryNamespace,
  memorySchemaVersion,
} from './memory-identity.js';

/**
 * Schema 2 document metadata and the three frozen digest identities
 * (WP1 T01-06, design §3.4/§3.6.2):
 *
 * - `semanticDigest`: kind + normalized conclusion; dedupe identity only.
 * - `contentDigest`: canonical shared metadata (minus the digest field itself
 *   and device-local fields) plus the Markdown narrative body; version identity.
 * - `parentContentDigest`: the direct ancestor's contentDigest; stored locally,
 *   never part of its own digest input.
 *
 * Device-local revision, verification records, storage operations, capture
 * events and derived Core projections are excluded from contentDigest.
 */
const memoryDocumentTypes = [
  'input',
  'finding',
  'experience',
  'handoff',
  'working',
  'episode',
] as const;
export type MemoryDocumentType = (typeof memoryDocumentTypes)[number];

const memoryDocumentKinds = ['input', 'episode', 'working', 'distilled'] as const;
export type MemoryDocumentKind = (typeof memoryDocumentKinds)[number];

const memoryDocumentStatuses = [
  'active',
  'blocked',
  'proposed',
  'complete',
  'superseded',
  'archived',
] as const;
export type MemoryDocumentStatus = (typeof memoryDocumentStatuses)[number];

const memoryDisclosureValues = ['project', 'shared', 'deny'] as const;
export type MemoryDisclosure = (typeof memoryDisclosureValues)[number];

export interface MemoryRelevance {
  paths: string[];
  workstreams: string[];
  sessions: string[];
}

export interface MemoryDocumentMetadata {
  schemaVersion: typeof memorySchemaVersion;
  memoryId: string;
  type: MemoryDocumentType;
  kind: MemoryDocumentKind;
  status: MemoryDocumentStatus;
  title: string;
  summary: string;
  namespace: MemoryNamespace;
  disclosure: MemoryDisclosure;
  relevance: MemoryRelevance;
  sourceProject?: string;
  factClass?: string;
  retention?: 'workstream' | 'durable';
  sourceRefs: string[];
  createdAt: string;
  updatedAt: string;
  expiresAt?: string;
  bodyPath: string;
  semanticDigest: string;
  /** Device-local CAS counter; excluded from contentDigest and portable records. */
  revision: number;
  /** Direct ancestor version; excluded from its own contentDigest input. */
  parentContentDigest?: string;
  contentDigest: string;
}

export function emptyRelevance(): MemoryRelevance {
  return { paths: [], workstreams: [], sessions: [] };
}

export function normalizeRelevance(relevance: MemoryRelevance): MemoryRelevance {
  return {
    paths: canonicalSet(relevance.paths),
    workstreams: canonicalSet(relevance.workstreams),
    sessions: canonicalSet(relevance.sessions),
  };
}

/** Narrative body normalization frozen for digest computation. */
export function normalizeBody(body: string): string {
  const normalized = body.normalize('NFC').replaceAll('\r\n', '\n').replace(/\s+$/u, '');
  return normalized === '' ? '' : `${normalized}\n`;
}

/**
 * Shared metadata entering contentDigest. `contentDigest` itself, the local
 * `revision` and `parentContentDigest` are removed; everything else in the
 * canonical record (including sourceRefs, namespace, relevance, disclosure)
 * participates.
 */
function sharedMetadataForDigest(
  metadata: Omit<MemoryDocumentMetadata, 'contentDigest'> & { contentDigest?: string },
): Record<string, unknown> {
  const {
    contentDigest: _self,
    revision: _revision,
    parentContentDigest: _parent,
    ...shared
  } = metadata;
  return {
    ...shared,
    relevance: normalizeRelevance(shared.relevance),
    sourceRefs: canonicalSet(shared.sourceRefs),
  };
}

export function documentContentDigest(
  metadata: Omit<MemoryDocumentMetadata, 'contentDigest'> & { contentDigest?: string },
  body: string,
): string {
  return sha256Text(
    canonicalJsonString({ ...sharedMetadataForDigest(metadata), body: normalizeBody(body) }),
  );
}

function normalizeConclusion(conclusion: string): string {
  return conclusion.normalize('NFC').trim().replace(/\s+/gu, ' ');
}

/** kind + normalized conclusion semantic identity (finding/experience dedupe). */
export function conclusionSemanticDigest(kind: string, conclusion: string): string {
  return sha256Text(canonicalJsonString({ kind, conclusion: normalizeConclusion(conclusion) }));
}

/** kind + normalized body semantic identity for documents without a conclusion. */
export function bodySemanticDigest(kind: string, body: string): string {
  return sha256Text(canonicalJsonString({ kind, body: normalizeBody(body) }));
}

export interface ProfileRecord {
  schemaVersion: typeof memorySchemaVersion;
  key: string;
  value: string;
  evidence: 'explicit' | 'observed' | 'inferred';
  confidence: 'high' | 'medium' | 'low';
  sourceRef: string;
  createdAt: string;
  updatedAt: string;
  /** Device-local CAS counter; excluded from contentDigest. */
  revision: number;
  parentContentDigest?: string;
  contentDigest: string;
}

/** Profile records share the document digest exclusion rules (design §3.6.2). */
export function profileContentDigest(
  record: Omit<ProfileRecord, 'contentDigest'> & { contentDigest?: string },
): string {
  const {
    contentDigest: _self,
    revision: _revision,
    parentContentDigest: _parent,
    ...shared
  } = record;
  return sha256Text(canonicalJsonString(shared));
}

const identityFrontmatterPattern =
  /^---\n(?:schemaVersion: 2\nmemoryId: (mem_[a-f0-9]{32})|memoryId: (mem_[a-f0-9]{32})\nschemaVersion: 2)\n---\n/;

export interface ParsedBodyDocument {
  memoryId: string;
  body: string;
}

/** Render the only allowed Markdown identity frontmatter plus narrative body. */
export function renderBodyDocument(memoryId: string, body: string): string {
  assertMemoryId(memoryId);
  return `---\nschemaVersion: ${memorySchemaVersion}\nmemoryId: ${memoryId}\n---\n\n${normalizeBody(body)}`;
}

/**
 * Parse a schema 2 body file. Any other frontmatter (including every legacy
 * field) is rejected fail-closed; there is no legacy reader or migration.
 */
export function parseBodyDocument(content: string, artifact = 'Memory body'): ParsedBodyDocument {
  const normalized = content.replaceAll('\r\n', '\n');
  const match = normalized.match(identityFrontmatterPattern);
  if (!match) {
    if (normalized.startsWith('---\n')) {
      const version = normalized.match(/^---\n(?:.*\n)*?schema(?:Version|-version): *([^\n]+)\n/);
      throw new UnsupportedSchemaError(artifact, version?.[1] ?? 'unknown', memorySchemaVersion);
    }
    throw new UnsupportedSchemaError(artifact, 'missing-identity', memorySchemaVersion);
  }
  const memoryId = match[1] ?? match[2];
  assertMemoryId(memoryId);
  const remainder = normalized.slice(match[0].length);
  const body = remainder.startsWith('\n') ? remainder.slice(1) : remainder;
  return { memoryId, body };
}

export function assertMetadataIdentity(metadata: MemoryDocumentMetadata): void {
  assertMemoryId(metadata.memoryId);
  assertMemoryNamespace(metadata.namespace);
  if (metadata.schemaVersion !== memorySchemaVersion) {
    throw new UnsupportedSchemaError(
      'Memory metadata',
      metadata.schemaVersion,
      memorySchemaVersion,
    );
  }
}
