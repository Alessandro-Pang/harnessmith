import type { SqliteConnection } from './driver/contracts.js';
import type { MemoryNamespace } from './memory-identity.js';
import { boundedAll } from './storage-db.js';

/**
 * Direct semantic-identity lookup for automatic capture dedup. A bounded
 * ranking window could miss an existing match beyond its first page and
 * silently create a duplicate; the digest predicate runs in SQL under the
 * same legal-disclosure contract. LIMIT 2 keeps the read bounded while
 * proving ambiguity.
 */
export function querySemanticDuplicateIds(
  db: SqliteConnection,
  namespace: MemoryNamespace,
  semanticDigest: string,
): string[] {
  const rows = boundedAll<{ memory_id: string }>(
    db,
    `SELECT memory_id FROM memory_documents
     WHERE namespace = ?
       AND disclosure IN ('project', 'shared')
       AND (disclosure <> 'shared' OR namespace = 'global:shared')
       AND semantic_digest = ?
     ORDER BY updated_at DESC, memory_id LIMIT 2`,
    [namespace, semanticDigest],
    2,
  );
  return rows.map((row) => row.memory_id);
}
