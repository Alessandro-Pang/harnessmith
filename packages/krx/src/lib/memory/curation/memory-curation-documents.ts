import type { SqliteConnection } from '../storage/driver/contracts.js';
import { boundedAll } from '../storage/storage-db.js';
import { type DocumentRow, readDocumentSources } from '../storage/storage-rows.js';

/**
 * Schema 2 curation documents: projected from the managed SQLite store, never
 * from legacy Markdown frontmatter. Identity is the stable `memoryId`.
 */
export interface CurationDocument {
  reference: string;
  name: string;
  type: string;
  kind: string;
  status: string;
  expires?: string;
  retention?: string;
  workstream?: string;
  session?: string;
  taskId?: string;
  sourceRefs: string[];
  references: string[];
  sourceDigest: string;
}

function parseArray(value: string): string[] {
  const parsed: unknown = JSON.parse(value);
  return Array.isArray(parsed)
    ? parsed.filter((item): item is string => typeof item === 'string')
    : [];
}

function documentFromRow(db: SqliteConnection, row: DocumentRow): CurationDocument {
  const sourceRefs = readDocumentSources(db, row.memory_id);
  const workstreams = parseArray(row.relevance_workstreams);
  const sessions = parseArray(row.relevance_sessions);
  const taskId = sourceRefs
    .map((reference) => /^task:([^\s:]+)$/u.exec(reference)?.[1])
    .find((value): value is string => Boolean(value));
  const references = (
    db
      .prepare(
        `SELECT target_memory_id FROM memory_links
         WHERE source_memory_id = ? ORDER BY target_memory_id LIMIT 512`,
      )
      .all(row.memory_id) as Array<{ target_memory_id: string }>
  ).map((link) => link.target_memory_id);
  return {
    reference: `memory:${row.memory_id}`,
    name: row.memory_id,
    type: row.type,
    kind: row.kind,
    status: row.status,
    ...(row.expires_at === null ? {} : { expires: row.expires_at }),
    ...(row.retention === null ? {} : { retention: row.retention }),
    ...(workstreams[0] === undefined ? {} : { workstream: workstreams[0] }),
    ...(sessions[0] === undefined ? {} : { session: sessions[0] }),
    ...(taskId === undefined ? {} : { taskId }),
    sourceRefs,
    references,
    sourceDigest: row.content_digest,
  };
}

export function loadCurationDocuments(db: SqliteConnection): CurationDocument[] {
  const rows = boundedAll<DocumentRow>(
    db,
    'SELECT * FROM memory_documents ORDER BY memory_id LIMIT 4096',
    [],
    4096,
  );
  return rows.map((row) => documentFromRow(db, row));
}
