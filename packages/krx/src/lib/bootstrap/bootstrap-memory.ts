import { UnsupportedSchemaError } from '@kyrbis/shared/errors/unsupported-schema';
import type { ProjectSnapshot, Runtime } from '../../types.js';
import type {
  MemoryFactClass,
  MemoryFactClassification,
} from '../contract/memory-fact-semantics.js';
import { memoryHardBudgetPrefix } from '../memory/core/memory-core-budget.js';
import type { MemoryMaintenanceReport } from '../memory/maintenance/memory-maintenance.js';
import { resolveProjectMemoryContext } from '../memory/project/project-memory-context.js';
import type { SqliteConnection } from '../memory/storage/driver/contracts.js';
import { documentReference, type MemoryNamespace } from '../memory/storage/memory-identity.js';
import { storageBodyConsistency } from '../memory/storage/storage-body.js';
import { countRows, openStorageDb, storageQueryRowLimit } from '../memory/storage/storage-db.js';
import { detectStorageLayout } from '../memory/storage/storage-layout.js';
import {
  filterByRelevance,
  queryDocumentRows,
  type RelevanceContext,
} from '../memory/storage/storage-query.js';
import { type DocumentRow, readDocumentRow } from '../memory/storage/storage-rows.js';
import { pendingStorageOperations } from '../memory/storage/write/write-validated.js';
import {
  authorizedNamespaces,
  type BootstrapCoreProjection,
  classifyManagedReadFailure,
  coreIdentities,
  coreProjection,
  metadataFromRow,
} from './bootstrap-memory-core.js';

export type { BootstrapCoreIdentity } from './bootstrap-memory-core.js';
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
  core: BootstrapCoreProjection | null;
  maintenance: MemoryMaintenanceReport | null;
  discoveredMetadata: number;
}

function emptyRead(state: BootstrapState, discoveredMetadata = 0): BootstrapMemoryRead {
  return { state, metadata: [], core: null, maintenance: null, discoveredMetadata };
}

/** Relevance-filtered metadata candidates with the bounded budget reasons. */
function selectMetadataCandidates(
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

/** Whole-store DB↔body consistency, shared with `memory check`/`memory status`. Drift
 * fails closed; an exhausted budget recommends nothing (candidates may be unexamined). */
function applyBodyConsistency(
  db: SqliteConnection,
  root: string,
  core: BootstrapCoreProjection,
  relevantRows: DocumentRow[],
): { metadata: BootstrapMetadata[]; consistency: ReturnType<typeof storageBodyConsistency> } {
  const consistency = storageBodyConsistency(db, root);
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

/** Schema 2 bootstrap Memory read (WP2/WP3 boundary): bounded SQL candidates plus the
 * derived Core projection with carried identity. Legacy frontmatter is never scanned;
 * old layouts fail closed; every post-open failure is classified, never escaped. */
function readManagedMemory(
  root: string,
  reasons: string[],
  relevance: RelevanceContext,
): BootstrapMemoryRead {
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
    const { namespaces, relevantRows, total } = selectMetadataCandidates(db, relevance, reasons);
    const core = coreProjection(db);
    const coreIdentityRead = coreIdentities(db, namespaces, relevance, reasons);
    core.identities = coreIdentityRead.identities;
    // Only authorized, relevance-passing references (plus profile) surface; nothing leaks.
    const identityReferences = new Set(
      coreIdentityRead.identities.map((identity) => identity.reference),
    );
    core.references = core.references.filter(
      (reference) => reference === 'memory:profile' || identityReferences.has(reference),
    );
    const { metadata, consistency } = applyBodyConsistency(db, root, core, relevantRows);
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
  } catch (error) {
    const failure = classifyManagedReadFailure(error);
    reasons.push(failure.reason);
    return emptyRead(failure.state);
  } finally {
    db.close();
  }
}

export function readBootstrapMemory(
  runtime: Runtime,
  snapshot: ProjectSnapshot,
  reasons: string[],
  relevance: RelevanceContext = {},
): BootstrapMemoryRead {
  // Binding gate before any read: the snapshot path alone never authorizes opening a
  // project entity. Only a bound central project (or the independent global personal root)
  // exposes readable Memory facts; unbound/conflicting checkouts are classified, never opened.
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
    return readManagedMemory(memoryRoot, reasons, relevance);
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
