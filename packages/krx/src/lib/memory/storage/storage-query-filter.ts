import type { SqliteConnection } from './driver/contracts.js';
import type { MemoryDisclosure, MemoryDocumentStatus } from './memory-digest.js';
import type { MemoryNamespace } from './memory-identity.js';
import type { DocumentKeyset } from './storage-cursor.js';
import { boundedAll, storageQueryRowLimit } from './storage-db.js';
import type { DocumentRow } from './storage-rows.js';

export interface DocumentQueryOptions {
  /** Authorized namespaces; an explicit empty set returns no candidates. */
  namespaces: readonly MemoryNamespace[];
  disclosures?: readonly MemoryDisclosure[];
  statuses?: readonly MemoryDocumentStatus[];
  semanticDigest?: string;
  limit?: number;
  /** Keyset cursor: only rows strictly after (updated_at DESC, memory_id) this point. */
  after?: DocumentKeyset;
}

function documentFilter({
  namespaces,
  disclosures = ['project', 'shared'],
  statuses,
  semanticDigest,
  after,
}: DocumentQueryOptions): { clause: string; params: Array<string | number> } {
  const conditions = [
    `namespace IN (${namespaces.map(() => '?').join(', ')})`,
    `disclosure IN (${disclosures.map(() => '?').join(', ')})`,
    // `shared` disclosure is only legal on the global shared namespace.
    `(disclosure <> 'shared' OR namespace = 'global:shared')`,
    ...(semanticDigest === undefined ? [] : [`semantic_digest = ?`]),
  ];
  const params: Array<string | number> = [...namespaces, ...disclosures];
  if (semanticDigest !== undefined) params.push(semanticDigest);
  if (statuses && statuses.length > 0) {
    conditions.push(`status IN (${statuses.map(() => '?').join(', ')})`);
    params.push(...statuses);
  }
  if (after) {
    conditions.push(`(updated_at < ? OR (updated_at = ? AND memory_id > ?))`);
    params.push(after.updatedAt, after.updatedAt, after.memoryId);
  }
  return { clause: conditions.join(' AND '), params };
}

export function queryDocumentRows(
  db: SqliteConnection,
  options: DocumentQueryOptions,
): DocumentRow[] {
  const { namespaces, disclosures = ['project', 'shared'], limit = storageQueryRowLimit } = options;
  if (namespaces.length === 0 || disclosures.length === 0) return [];
  if (!Number.isInteger(limit) || limit < 1 || limit > storageQueryRowLimit) {
    throw new Error(`Invalid storage query limit: ${limit}`);
  }
  const { clause, params } = documentFilter(options);
  params.push(limit);
  return boundedAll<DocumentRow>(
    db,
    `SELECT * FROM memory_documents WHERE ${clause}
     ORDER BY updated_at DESC, memory_id LIMIT ?`,
    params,
    limit,
  );
}

/** Bounded total for the same namespace/disclosure/keyset filter used by list pagination. */
export function countDocumentRows(db: SqliteConnection, options: DocumentQueryOptions): number {
  const { namespaces, disclosures = ['project', 'shared'] } = options;
  if (namespaces.length === 0 || disclosures.length === 0) return 0;
  const { clause, params } = documentFilter(options);
  const row = db
    .prepare(`SELECT COUNT(*) AS total FROM memory_documents WHERE ${clause}`)
    .get(...params) as { total: number } | undefined;
  return row?.total ?? 0;
}
