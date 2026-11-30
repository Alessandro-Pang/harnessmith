import type { SqliteConnection } from '../storage/driver/contracts.js';
import type { MemoryNamespace } from '../storage/memory-identity.js';
import { boundedAll } from '../storage/storage-db.js';
import { StorageFailureError } from '../storage/storage-errors.js';
import type { DocumentRow } from '../storage/storage-rows.js';

/**
 * Identity-first handoff candidate reads. The workstream identity is filtered
 * in SQL before any window, so a target older than the 256 most recently
 * updated handoffs stays reachable; a candidate set at the budget fails closed
 * because completeness can no longer be proven.
 */

export const handoffCandidateWindowLimit = 256;

/** LIKE prefilter for JSON-array identity columns; JS still matches exactly. */
export function likeContains(value: string): string {
  const escaped = value.replaceAll('\\', '\\\\').replaceAll('%', '\\%').replaceAll('_', '\\_');
  return `%${escaped}%`;
}

/** All handoff documents of one workstream, any status, identity-prefiltered. */
export function workstreamHandoffCandidates(
  db: SqliteConnection,
  namespace: MemoryNamespace,
  sessionBase: string,
): DocumentRow[] {
  const rows = boundedAll<DocumentRow>(
    db,
    `SELECT * FROM memory_documents
     WHERE namespace = ? AND type = 'handoff'
       AND relevance_workstreams LIKE ? ESCAPE '\\'
     ORDER BY updated_at DESC, memory_id LIMIT ${handoffCandidateWindowLimit}`,
    [namespace, likeContains(sessionBase)],
  );
  if (rows.length >= handoffCandidateWindowLimit) {
    throw new StorageFailureError(
      'storage-inconsistent',
      `Handoff workstream candidates truncated: ${sessionBase} reached the ${handoffCandidateWindowLimit} row budget; completeness cannot be proven`,
    );
  }
  return rows;
}
