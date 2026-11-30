import { UnsupportedSchemaError } from '@kyrbis/shared/errors/unsupported-schema';
import { classifyMemoryFact } from '../contract/memory-fact-semantics.js';
import {
  type MemoryCoreBudgetReport,
  memoryCoreBudget,
} from '../memory/core/memory-core-budget.js';
import { readCoreEntries, renderCoreText } from '../memory/storage/core-projection.js';
import type { SqliteConnection } from '../memory/storage/driver/contracts.js';
import {
  documentReference,
  isMemoryNamespace,
  type MemoryNamespace,
} from '../memory/storage/memory-identity.js';
import { boundedAll } from '../memory/storage/storage-db.js';
import { filterByRelevance, type RelevanceContext } from '../memory/storage/storage-query.js';
import type { DocumentRow } from '../memory/storage/storage-rows.js';
import type { BootstrapMetadata, BootstrapState } from './bootstrap-memory.js';

/** Core projection identity and managed-read failure classification helpers. */

export interface BootstrapCoreIdentity {
  reference: string;
  status: string;
  requiresReverification: boolean;
}

export interface BootstrapCoreProjection {
  budget: MemoryCoreBudgetReport;
  references: string[];
  /**
   * Identity carried by Core itself (bounded join), so recommendations do not
   * depend on the truncated metadata slice. Optional for legacy read shapes.
   */
  identities?: BootstrapCoreIdentity[];
}

export function metadataFromRow(row: DocumentRow): BootstrapMetadata {
  const semantics = classifyMemoryFact(
    new Map<string, unknown>([
      ['fact-class', row.fact_class],
      ['type', row.type === 'handoff' ? 'session-handoff' : row.type],
    ]),
  );
  return {
    path: row.body_path,
    type: row.type,
    kind: row.kind,
    status: row.status,
    updated: row.updated_at,
    title: row.title,
    ...semantics,
  };
}

/**
 * Classify any failure raised after the managed DB was opened. Structural
 * damage (missing tables/columns, malformed images) is `invalid`; transient or
 * unclassifiable failures stay `inconclusive`. Neither may escape the read.
 */
export function classifyManagedReadFailure(error: unknown): {
  state: BootstrapState;
  reason: string;
} {
  if (error instanceof UnsupportedSchemaError) {
    return {
      state: 'invalid',
      reason: `Memory unsupported-schema: ${error.artifact} found ${String(error.foundVersion)}, expected ${error.expectedVersion}`,
    };
  }
  const message = String(error instanceof Error ? error.message : error);
  if (
    /no such table|no such column|database disk image is malformed|malformed database schema/i.test(
      message,
    )
  ) {
    return {
      state: 'invalid',
      reason: `Memory invalid: managed storage is structurally broken: ${message}`,
    };
  }
  return { state: 'inconclusive', reason: `Memory inconclusive: managed read failed: ${message}` };
}

export function coreProjection(db: SqliteConnection): BootstrapCoreProjection {
  const entries = readCoreEntries(db, 256);
  return {
    budget: memoryCoreBudget(renderCoreText(entries)),
    references: entries.map((entry) => entry.reference),
  };
}

/**
 * Bounded identity join for Core document entries: status and fact semantics
 * travel with Core even when the document sorts outside the metadata slice.
 * Disclosure/namespace rules match the metadata candidate query.
 */
export function coreIdentities(
  db: SqliteConnection,
  namespaces: readonly MemoryNamespace[],
  relevance: RelevanceContext,
  reasons: string[],
): { identities: BootstrapCoreIdentity[]; excluded: Set<string> } {
  if (namespaces.length === 0) return { identities: [], excluded: new Set() };
  const rows = boundedAll<DocumentRow>(
    db,
    `SELECT d.* FROM core_entries c
     JOIN memory_documents d ON d.memory_id = c.memory_id
     WHERE c.entry_kind = 'document'
       AND d.namespace IN (${namespaces.map(() => '?').join(', ')})
       AND d.disclosure IN ('project', 'shared')
       AND (d.disclosure <> 'shared' OR d.namespace = 'global:shared')
     ORDER BY c.rank, c.reference LIMIT 256`,
    [...namespaces],
    256,
  );
  // Relevance is applied before Core recommendations, not after the metadata
  // slice: a restricted document outside the context never becomes a read.
  const relevant = filterByRelevance(rows, relevance);
  const excluded = new Set(
    rows.filter((row) => !relevant.includes(row)).map((row) => documentReference(row.body_path)),
  );
  if (excluded.size > 0) {
    reasons.push(
      `Memory core relevance filtered: ${excluded.size} of ${rows.length} core documents excluded by context`,
    );
  }
  const identities = relevant.map((row) => {
    const metadata = metadataFromRow(row);
    return {
      reference: documentReference(row.body_path),
      status: metadata.status,
      requiresReverification: metadata.requiresReverification,
    };
  });
  return { identities, excluded };
}

export function authorizedNamespaces(db: SqliteConnection): MemoryNamespace[] {
  // Namespace/disclosure-filtered SQL candidates (design §4.2): the authorized
  // namespaces present in this root, bounded and stably ordered, feed the
  // disclosure-aware query instead of a raw full-table scan.
  return boundedAll<{ namespace: string }>(
    db,
    'SELECT DISTINCT namespace FROM memory_documents ORDER BY namespace LIMIT ?',
    [8],
    8,
  )
    .map((row) => row.namespace)
    .filter((value): value is MemoryNamespace => isMemoryNamespace(value));
}
