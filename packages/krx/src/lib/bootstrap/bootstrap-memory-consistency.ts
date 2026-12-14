import type { SqliteConnection } from '../memory/storage/driver/contracts.js';
import { documentReference, type MemoryNamespace } from '../memory/storage/memory-identity.js';
import { storageBodyConsistency } from '../memory/storage/storage-body.js';
import { countRows, storageQueryRowLimit } from '../memory/storage/storage-db.js';
import {
  filterByRelevance,
  queryDocumentRows,
  type RelevanceContext,
} from '../memory/storage/storage-query.js';
import { type DocumentRow, readDocumentRow } from '../memory/storage/storage-rows.js';
import type { BootstrapMetadata } from './bootstrap-memory.js';
import {
  authorizedNamespaces,
  type BootstrapCoreProjection,
  metadataFromRow,
} from './bootstrap-memory-core.js';

/** Bounded metadata candidates returned by one bootstrap read. */
export const bootstrapMetadataLimit = 64;
/** Only selected bodies may be read, and their total is capped at 4 MiB. */
export const bootstrapMemoryBodyByteLimit = 4 * 1024 * 1024;

/**
 * Whole-store DB↔body consistency, shared with `memory check`/`memory status`. Drift
 * fails closed; an exhausted row or byte budget recommends nothing (candidates may be
 * unexamined).
 */
export function applyBodyConsistency(
  db: SqliteConnection,
  root: string,
  core: BootstrapCoreProjection,
  relevantRows: DocumentRow[],
): { metadata: BootstrapMetadata[]; consistency: ReturnType<typeof storageBodyConsistency> } {
  const consistency = storageBodyConsistency(db, root, {
    byteBudget: bootstrapMemoryBodyByteLimit,
  });
  const inconsistent = new Set(consistency.inconsistentMemoryIds);
  const metadata = consistency.complete
    ? relevantRows
        .filter((row) => !inconsistent.has(row.memory_id))
        .slice(0, bootstrapMetadataLimit)
        .map(metadataFromRow)
    : [];
  if (!consistency.complete) {
    // Unexamined documents are never recommended: Core identity/references drop entirely.
    core.identities = [];
    core.references = [];
  } else if (inconsistent.size > 0) {
    // Drifted documents lose Core identity/reference so recommendations never resurrect them.
    const inconsistentReferences = new Set(
      consistency.inconsistentMemoryIds.flatMap((memoryId) => {
        const row = readDocumentRow(db, memoryId);
        return row ? [documentReference(row.body_path)] : [];
      }),
    );
    core.identities = (core.identities ?? []).filter(
      (identity) => !inconsistentReferences.has(identity.reference),
    );
    core.references = core.references.filter((reference) => !inconsistentReferences.has(reference));
  }
  return { metadata, consistency };
}

/** Bounded SQL metadata candidate budget (design §4.1): 256 rows max. */
export const bootstrapMemoryCandidateRowLimit = storageQueryRowLimit;

/** Relevance-filtered metadata candidates with the bounded budget reasons. */
export function selectMetadataCandidates(
  db: SqliteConnection,
  relevance: RelevanceContext,
  reasons: string[],
): { namespaces: MemoryNamespace[]; relevantRows: DocumentRow[]; total: number } {
  const total = countRows(db, 'memory_documents');
  const namespaces = authorizedNamespaces(db);
  const rows = queryDocumentRows(db, {
    namespaces,
    disclosures: ['project', 'shared'],
    limit: bootstrapMemoryCandidateRowLimit,
  });
  const relevantRows = filterByRelevance(rows, relevance);
  if (relevantRows.length < rows.length) {
    reasons.push(
      `Memory relevance filtered: ${rows.length - relevantRows.length} of ${rows.length} candidates excluded by context`,
    );
  }
  if (total > bootstrapMemoryCandidateRowLimit) {
    reasons.push(
      `Memory metadata budget-exhausted: ${total} documents, ${bootstrapMemoryCandidateRowLimit} row budget`,
    );
  }
  if (total > bootstrapMetadataLimit) {
    reasons.push(
      `Memory metadata truncated: ${total} discovered, ${bootstrapMetadataLimit} returned`,
    );
  }
  return { namespaces, relevantRows, total };
}
