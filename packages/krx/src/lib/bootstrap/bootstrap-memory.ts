import { UnsupportedSchemaError } from '@kyrbis/shared/errors/unsupported-schema';
import type { ProjectSnapshot, Runtime } from '../../types.js';
import {
  classifyMemoryFact,
  type MemoryFactClass,
  type MemoryFactClassification,
} from '../contract/memory-fact-semantics.js';
import {
  type MemoryCoreBudgetReport,
  memoryCoreBudget,
  memoryHardBudgetPrefix,
} from '../memory/core/memory-core-budget.js';
import type { MemoryMaintenanceReport } from '../memory/maintenance/memory-maintenance.js';
import { resolveProjectMemoryContext } from '../memory/project/project-memory-context.js';
import { readCoreEntries, renderCoreText } from '../memory/storage/core-projection.js';
import type { SqliteConnection } from '../memory/storage/driver/contracts.js';
import { isMemoryNamespace, type MemoryNamespace } from '../memory/storage/memory-identity.js';
import { storageBodyConsistency } from '../memory/storage/storage-body.js';
import {
  boundedAll,
  countRows,
  openStorageDb,
  storageQueryRowLimit,
} from '../memory/storage/storage-db.js';
import { detectStorageLayout } from '../memory/storage/storage-layout.js';
import { queryDocumentRows } from '../memory/storage/storage-query.js';
import type { DocumentRow } from '../memory/storage/storage-rows.js';
import { pendingStorageOperations } from '../memory/storage/write/write-validated.js';

export {
  type BootstrapRecommendation,
  bootstrapBriefRecommendationLimit,
  bootstrapRecommendationLimit,
  recommendedBootstrapReads,
} from './bootstrap-recommendations.js';

export const bootstrapMetadataLimit = 64;
/** Bounded SQL metadata candidate budget (design §4.1): 256 rows max. */
export const bootstrapMemoryCandidateRowLimit = storageQueryRowLimit;
/** Only selected bodies may be read, and their total is capped at 4 MiB. */
export const bootstrapMemoryBodyByteLimit = 4 * 1024 * 1024;

export type BootstrapState = 'uninitialized' | 'partial' | 'valid' | 'invalid' | 'inconclusive';

export interface BootstrapMetadata {
  path: string;
  type: string;
  kind: string;
  status: string;
  updated: string;
  title: string;
  factClass: MemoryFactClass | null;
  classification: MemoryFactClassification;
  requiresReverification: boolean;
}

export interface BootstrapMemoryRead {
  state: BootstrapState;
  metadata: BootstrapMetadata[];
  core: { budget: MemoryCoreBudgetReport; references: string[] } | null;
  maintenance: MemoryMaintenanceReport | null;
  discoveredMetadata: number;
}

/**
 * Schema 2 bootstrap Memory read (WP2/WP3 boundary): bounded SQL metadata
 * candidates plus the derived Core projection. Legacy frontmatter is never
 * scanned; an old layout fails closed with a stable unsupported-schema reason.
 * Route/recommendation semantics are preserved through `core.references` and
 * the metadata reference mapping consumed by `recommendedBootstrapReads`.
 */
function metadataFromRow(row: DocumentRow): BootstrapMetadata {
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

function emptyRead(state: BootstrapState, discoveredMetadata = 0): BootstrapMemoryRead {
  return { state, metadata: [], core: null, maintenance: null, discoveredMetadata };
}

function coreProjection(db: SqliteConnection): {
  budget: MemoryCoreBudgetReport;
  references: string[];
} {
  const entries = readCoreEntries(db, 256);
  return {
    budget: memoryCoreBudget(renderCoreText(entries)),
    references: entries.map((entry) => entry.reference),
  };
}

function authorizedNamespaces(db: SqliteConnection): MemoryNamespace[] {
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

function metadataCandidates(
  db: SqliteConnection,
  reasons: string[],
): { total: number; rows: DocumentRow[] } {
  const total = countRows(db, 'memory_documents');
  const rows = queryDocumentRows(db, {
    namespaces: authorizedNamespaces(db),
    disclosures: ['project', 'shared'],
    limit: bootstrapMemoryCandidateRowLimit,
  });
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
  return { total, rows };
}

function readManagedMemory(root: string, reasons: string[]): BootstrapMemoryRead {
  let db: SqliteConnection;
  try {
    db = openStorageDb(root, { readOnly: true });
  } catch (error) {
    if (error instanceof UnsupportedSchemaError) {
      reasons.push(
        `Memory unsupported-schema: ${error.artifact} found ${String(error.foundVersion)}, expected ${error.expectedVersion}`,
      );
      return emptyRead('invalid');
    }
    reasons.push(`Memory inconclusive: SQLite unavailable: ${String(error)}`);
    return emptyRead('inconclusive');
  }
  try {
    const pending = pendingStorageOperations(db);
    if (pending.length > 0) {
      reasons.push(
        `Memory inconclusive: recovery-required for ${pending.length} storage operation(s)`,
      );
      return emptyRead('inconclusive');
    }
    const integrity = db.prepare('PRAGMA integrity_check').get() as { integrity_check: string };
    if (integrity.integrity_check !== 'ok') {
      reasons.push('Memory invalid: SQLite integrity_check failed');
      return emptyRead('invalid');
    }
    const { total, rows } = metadataCandidates(db, reasons);
    const core = coreProjection(db);
    // A managed layout is not automatically healthy: the whole-store DB↔body
    // consistency check is shared with `memory check`/`memory status`. Drift
    // fails closed; an exhausted budget stays inconclusive and recommends
    // nothing, because updated_at-ranked candidates are not guaranteed examined.
    const consistency = storageBodyConsistency(db, root);
    const inconsistent = new Set(consistency.inconsistentMemoryIds);
    const metadata = consistency.complete
      ? rows
          .filter((row) => !inconsistent.has(row.memory_id))
          .slice(0, bootstrapMetadataLimit)
          .map(metadataFromRow)
      : [];
    const read = { metadata, core, maintenance: null, discoveredMetadata: total };
    if (consistency.issues.length > 0) {
      reasons.push(
        `Memory invalid: ${consistency.inconsistentMemoryIds.length} document(s) failed DB/body consistency; drifted documents are not recommended`,
      );
      return { state: 'invalid', ...read };
    }
    if (!consistency.complete) {
      reasons.push(
        `Memory inconclusive: DB/body consistency budget exhausted: ${consistency.examined}/${consistency.total} examined; unexamined documents are not recommended`,
      );
      return { state: 'inconclusive', ...read };
    }
    if (core.budget.status === 'hard-limit') {
      reasons.push(
        `${memoryHardBudgetPrefix} (${core.budget.lines} lines, ${core.budget.bytes} bytes)`,
      );
      return { state: 'inconclusive', ...read };
    }
    return { state: 'valid', ...read };
  } finally {
    db.close();
  }
}

export function readBootstrapMemory(
  runtime: Runtime,
  snapshot: ProjectSnapshot,
  reasons: string[],
): BootstrapMemoryRead {
  // Binding gate before any read: the snapshot path alone never authorizes
  // opening a project entity. Only a bound central project (or the independent
  // global personal root) may expose readable Memory facts; an unbound or
  // conflicting checkout `.agent-docs` is classified shallowly but never opened,
  // even when it happens to hold a managed schema 2 layout.
  const context = resolveProjectMemoryContext(runtime, snapshot.root);
  const readable =
    context.rootKind === 'global-personal' ||
    (context.resolution === 'bound' && Boolean(context.projectId));
  const memoryRoot = readable ? context.memoryRoot : snapshot.memory.root;
  const layout = detectStorageLayout(memoryRoot);
  if (layout === 'managed') {
    if (!readable) {
      reasons.push(
        `Memory invalid: project Memory context is ${context.resolution}; unbound or conflicting checkout content is never read`,
      );
      return emptyRead('invalid');
    }
    return readManagedMemory(memoryRoot, reasons);
  }
  if (layout === 'legacy') {
    reasons.push(
      'Memory unsupported-schema: legacy Markdown layout found, expected schemaVersion 2; old data is not read, migrated or deleted',
    );
    return { state: 'invalid', metadata: [], core: null, maintenance: null, discoveredMetadata: 0 };
  }
  if (layout === 'occupied') {
    reasons.push('Memory partial: the root contains unmanaged content and no schema 2 database');
    return { state: 'partial', metadata: [], core: null, maintenance: null, discoveredMetadata: 0 };
  }
  const state = snapshot.memory.exists ? 'partial' : 'uninitialized';
  reasons.push(
    `Memory bootstrap skipped: project Memory is ${state === 'partial' ? 'only partially initialized' : 'not initialized'}`,
  );
  return { state, metadata: [], core: null, maintenance: null, discoveredMetadata: 0 };
}
