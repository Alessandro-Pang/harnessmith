import { canonicalJsonString } from './canonical-json.js';
import type { SqliteConnection } from './driver/contracts.js';
import type {
  MemoryDisclosure,
  MemoryDocumentKind,
  MemoryDocumentMetadata,
  MemoryDocumentStatus,
  MemoryDocumentType,
  MemoryRelevance,
} from './memory-digest.js';
import { assertMemoryNamespace, type MemoryNamespace } from './memory-identity.js';
import { StorageFailureError } from './storage-errors.js';

/** Raw `memory_documents` row shape (snake_case is storage-internal only). */
export interface DocumentRow {
  memory_id: string;
  namespace: string;
  body_path: string;
  type: string;
  kind: string;
  status: string;
  title: string;
  summary: string;
  disclosure: string;
  relevance_paths: string;
  relevance_workstreams: string;
  relevance_sessions: string;
  source_project: string | null;
  fact_class: string | null;
  retention: string | null;
  created_at: string;
  updated_at: string;
  expires_at: string | null;
  semantic_digest: string;
  content_digest: string;
  parent_content_digest: string | null;
  revision: number;
}

function parseStringArray(value: string, subject: string): string[] {
  const parsed: unknown = JSON.parse(value);
  if (!Array.isArray(parsed) || parsed.some((item) => typeof item !== 'string')) {
    throw new Error(`Invalid canonical relevance array for ${subject}`);
  }
  return parsed as string[];
}

function rowToMetadata(row: DocumentRow): MemoryDocumentMetadata {
  assertMemoryNamespace(row.namespace);
  const relevance: MemoryRelevance = {
    paths: parseStringArray(row.relevance_paths, row.memory_id),
    workstreams: parseStringArray(row.relevance_workstreams, row.memory_id),
    sessions: parseStringArray(row.relevance_sessions, row.memory_id),
  };
  return {
    schemaVersion: 2,
    memoryId: row.memory_id,
    type: row.type as MemoryDocumentType,
    kind: row.kind as MemoryDocumentKind,
    status: row.status as MemoryDocumentStatus,
    title: row.title,
    summary: row.summary,
    namespace: row.namespace as MemoryNamespace,
    disclosure: row.disclosure as MemoryDisclosure,
    relevance,
    ...(row.source_project === null ? {} : { sourceProject: row.source_project }),
    ...(row.fact_class === null ? {} : { factClass: row.fact_class }),
    ...(row.retention === null ? {} : { retention: row.retention as 'workstream' | 'durable' }),
    sourceRefs: [],
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(row.expires_at === null ? {} : { expiresAt: row.expires_at }),
    bodyPath: row.body_path,
    semanticDigest: row.semantic_digest,
    revision: row.revision,
    ...(row.parent_content_digest === null
      ? {}
      : { parentContentDigest: row.parent_content_digest }),
    contentDigest: row.content_digest,
  };
}

export function readDocumentRow(db: SqliteConnection, memoryId: string): DocumentRow | undefined {
  return db.prepare('SELECT * FROM memory_documents WHERE memory_id = ? LIMIT 1').get(memoryId) as
    | DocumentRow
    | undefined;
}

/** Hard source-ref budget; writes enforce it and reads never truncate silently. */
export const maximumDocumentSourceRefs = 512;

export function readDocumentSources(db: SqliteConnection, memoryId: string): string[] {
  const rows = db
    .prepare(
      'SELECT source_ref FROM memory_sources WHERE memory_id = ? ORDER BY source_ref LIMIT ?',
    )
    .all(memoryId, maximumDocumentSourceRefs + 1) as Array<{ source_ref: string }>;
  if (rows.length > maximumDocumentSourceRefs) {
    throw new StorageFailureError(
      'storage-inconsistent',
      `Memory source refs exceed the ${maximumDocumentSourceRefs} ref budget: ${memoryId}`,
    );
  }
  return rows.map((row) => row.source_ref);
}

export function metadataWithSources(
  db: SqliteConnection,
  row: DocumentRow,
): MemoryDocumentMetadata {
  return { ...rowToMetadata(row), sourceRefs: readDocumentSources(db, row.memory_id) };
}

/**
 * Metadata assembled from a row plus explicitly supplied source refs. Used by
 * read paths (search scan / index refresh) that verify DB↔body identity without
 * re-reading the row through a transaction.
 */
export function metadataWithSourceRefs(
  row: DocumentRow,
  sourceRefs: readonly string[],
): MemoryDocumentMetadata {
  return { ...rowToMetadata(row), sourceRefs: [...sourceRefs] };
}

export function upsertDocumentRow(db: SqliteConnection, metadata: MemoryDocumentMetadata): void {
  const relevance = metadata.relevance;
  db.prepare(
    `INSERT INTO memory_documents (
      memory_id, namespace, body_path, type, kind, status, title, summary, disclosure,
      relevance_paths, relevance_workstreams, relevance_sessions, source_project, fact_class,
      retention, created_at, updated_at, expires_at, semantic_digest, content_digest,
      parent_content_digest, revision
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(memory_id) DO UPDATE SET
      namespace = excluded.namespace,
      body_path = excluded.body_path,
      type = excluded.type,
      kind = excluded.kind,
      status = excluded.status,
      title = excluded.title,
      summary = excluded.summary,
      disclosure = excluded.disclosure,
      relevance_paths = excluded.relevance_paths,
      relevance_workstreams = excluded.relevance_workstreams,
      relevance_sessions = excluded.relevance_sessions,
      source_project = excluded.source_project,
      fact_class = excluded.fact_class,
      retention = excluded.retention,
      created_at = excluded.created_at,
      updated_at = excluded.updated_at,
      expires_at = excluded.expires_at,
      semantic_digest = excluded.semantic_digest,
      content_digest = excluded.content_digest,
      parent_content_digest = excluded.parent_content_digest,
      revision = excluded.revision`,
  ).run(
    metadata.memoryId,
    metadata.namespace,
    metadata.bodyPath,
    metadata.type,
    metadata.kind,
    metadata.status,
    metadata.title,
    metadata.summary,
    metadata.disclosure,
    canonicalJsonString(relevance.paths),
    canonicalJsonString(relevance.workstreams),
    canonicalJsonString(relevance.sessions),
    metadata.sourceProject ?? null,
    metadata.factClass ?? null,
    metadata.retention ?? null,
    metadata.createdAt,
    metadata.updatedAt,
    metadata.expiresAt ?? null,
    metadata.semanticDigest,
    metadata.contentDigest,
    metadata.parentContentDigest ?? null,
    metadata.revision,
  );
}

export function replaceDocumentSources(
  db: SqliteConnection,
  memoryId: string,
  sourceRefs: readonly string[],
  sourceProject?: string,
): void {
  db.prepare('DELETE FROM memory_sources WHERE memory_id = ?').run(memoryId);
  const insert = db.prepare(
    'INSERT INTO memory_sources (memory_id, source_ref, source_project) VALUES (?, ?, ?)',
  );
  for (const sourceRef of [...new Set(sourceRefs)].sort()) {
    insert.run(memoryId, sourceRef, sourceProject ?? null);
  }
}

const memoryLinkRelations = ['derived-from', 'supersedes', 'superseded-by'] as const;
export type MemoryLinkRelation = (typeof memoryLinkRelations)[number];

export interface MemoryLinkInput {
  relation: MemoryLinkRelation;
  targetMemoryId: string;
}

export function replaceDocumentLinks(
  db: SqliteConnection,
  memoryId: string,
  links: readonly MemoryLinkInput[],
): void {
  db.prepare('DELETE FROM memory_links WHERE source_memory_id = ?').run(memoryId);
  insertDocumentLinks(db, memoryId, links);
}

/** Read the outgoing links of one document (bounded, stable order). */
export function readDocumentLinks(db: SqliteConnection, memoryId: string): MemoryLinkInput[] {
  return (
    db
      .prepare(
        `SELECT relation, target_memory_id FROM memory_links
         WHERE source_memory_id = ? ORDER BY relation, target_memory_id LIMIT 512`,
      )
      .all(memoryId) as Array<{ relation: MemoryLinkRelation; target_memory_id: string }>
  ).map((row) => ({ relation: row.relation, targetMemoryId: row.target_memory_id }));
}

/** Documents that link *to* this document with the given relation (inbound). */
export function inboundDocumentLinks(
  db: SqliteConnection,
  memoryId: string,
  relation?: MemoryLinkRelation,
): Array<{ sourceMemoryId: string; relation: MemoryLinkRelation }> {
  const rows = relation
    ? (db
        .prepare(
          `SELECT source_memory_id, relation FROM memory_links
           WHERE target_memory_id = ? AND relation = ? ORDER BY source_memory_id LIMIT 512`,
        )
        .all(memoryId, relation) as Array<{
        source_memory_id: string;
        relation: MemoryLinkRelation;
      }>)
    : (db
        .prepare(
          `SELECT source_memory_id, relation FROM memory_links
           WHERE target_memory_id = ? ORDER BY source_memory_id, relation LIMIT 512`,
        )
        .all(memoryId) as Array<{ source_memory_id: string; relation: MemoryLinkRelation }>);
  return rows.map((row) => ({ sourceMemoryId: row.source_memory_id, relation: row.relation }));
}

function insertDocumentLinks(
  db: SqliteConnection,
  memoryId: string,
  links: readonly MemoryLinkInput[],
): void {
  // OR IGNORE keeps repeated relational writes idempotent against the
  // (source, target, relation) primary key.
  const insert = db.prepare(
    'INSERT OR IGNORE INTO memory_links (source_memory_id, target_memory_id, relation) VALUES (?, ?, ?)',
  );
  const seen = new Set<string>();
  for (const link of links) {
    const identity = `${link.relation}:${link.targetMemoryId}`;
    if (seen.has(identity)) continue;
    seen.add(identity);
    insert.run(memoryId, link.targetMemoryId, link.relation);
  }
}

/** Add links to a document without disturbing its body or content identity. */
export function addDocumentLinks(
  db: SqliteConnection,
  memoryId: string,
  links: readonly MemoryLinkInput[],
): void {
  insertDocumentLinks(db, memoryId, links);
}
