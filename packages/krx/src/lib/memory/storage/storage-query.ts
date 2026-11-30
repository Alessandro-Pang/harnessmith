import { canonicalJsonString, canonicalSet, sha256Text } from './canonical-json.js';
import type { SqliteConnection } from './driver/contracts.js';
import type { MemoryDisclosure, MemoryDocumentStatus } from './memory-digest.js';
import type { MemoryNamespace } from './memory-identity.js';
import { boundedAll, storageQueryRowLimit } from './storage-db.js';
import type { DocumentRow } from './storage-rows.js';

/**
 * Namespace/disclosure/relevance contract (WP2 T02-02/03, design §4.2):
 *
 * - disclosure is applied in SQL *before* ranking; an empty authorization set
 *   returns no rows;
 * - `shared` rows only ever come from the `global:shared` namespace and only
 *   the explicit global shared writer may create them;
 * - relevance filters automatic injection, not explicit reads inside the
 *   owning namespace;
 * - cache/index keys include namespace, root kind, disclosure and relevance
 *   policy so isolation survives caching.
 */
export interface DocumentQueryOptions {
  /** Authorized namespaces; an explicit empty set returns no candidates. */
  namespaces: readonly MemoryNamespace[];
  disclosures?: readonly MemoryDisclosure[];
  statuses?: readonly MemoryDocumentStatus[];
  limit?: number;
}

export function queryDocumentRows(
  db: SqliteConnection,
  {
    namespaces,
    disclosures = ['project', 'shared'],
    statuses,
    limit = storageQueryRowLimit,
  }: DocumentQueryOptions,
): DocumentRow[] {
  if (namespaces.length === 0 || disclosures.length === 0) return [];
  if (!Number.isInteger(limit) || limit < 1 || limit > storageQueryRowLimit) {
    throw new Error(`Invalid storage query limit: ${limit}`);
  }
  const conditions = [
    `namespace IN (${namespaces.map(() => '?').join(', ')})`,
    `disclosure IN (${disclosures.map(() => '?').join(', ')})`,
    // `shared` disclosure is only legal on the global shared namespace.
    `(disclosure <> 'shared' OR namespace = 'global:shared')`,
  ];
  const params: Array<string | number> = [...namespaces, ...disclosures];
  if (statuses && statuses.length > 0) {
    conditions.push(`status IN (${statuses.map(() => '?').join(', ')})`);
    params.push(...statuses);
  }
  params.push(limit);
  return boundedAll<DocumentRow>(
    db,
    `SELECT * FROM memory_documents WHERE ${conditions.join(' AND ')}
     ORDER BY updated_at DESC, memory_id LIMIT ?`,
    params,
    limit,
  );
}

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

const statusRank: Record<MemoryDocumentStatus, number> = {
  blocked: 0,
  active: 1,
  proposed: 2,
  complete: 3,
  superseded: 4,
  archived: 5,
};

/** Ranking happens only after the disclosure-filtered SQL candidate set. */
export function rankDocumentRows(rows: readonly DocumentRow[]): DocumentRow[] {
  return [...rows].sort(
    (left, right) =>
      (statusRank[left.status as MemoryDocumentStatus] ?? 9) -
        (statusRank[right.status as MemoryDocumentStatus] ?? 9) ||
      right.updated_at.localeCompare(left.updated_at) ||
      left.memory_id.localeCompare(right.memory_id),
  );
}

export interface RelevanceContext {
  paths?: readonly string[];
  workstreams?: readonly string[];
  sessions?: readonly string[];
}

function parseArray(value: string): string[] {
  const parsed: unknown = JSON.parse(value);
  return Array.isArray(parsed)
    ? parsed.filter((item): item is string => typeof item === 'string')
    : [];
}

function pathMatches(rowPaths: readonly string[], contextPaths: readonly string[]): boolean {
  return rowPaths.some((rowPath) =>
    contextPaths.some(
      (contextPath) => contextPath === rowPath || contextPath.startsWith(`${rowPath}/`),
    ),
  );
}

/**
 * Automatic-injection filter. A document with no relevance restriction matches
 * any context; otherwise at least one declared dimension must intersect.
 */
export function filterByRelevance(
  rows: readonly DocumentRow[],
  context: RelevanceContext,
): DocumentRow[] {
  const paths = context.paths ?? [];
  const workstreams = new Set(context.workstreams ?? []);
  const sessions = new Set(context.sessions ?? []);
  return rows.filter((row) => {
    const rowPaths = parseArray(row.relevance_paths);
    const rowWorkstreams = parseArray(row.relevance_workstreams);
    const rowSessions = parseArray(row.relevance_sessions);
    if (rowPaths.length === 0 && rowWorkstreams.length === 0 && rowSessions.length === 0) {
      return true;
    }
    if (rowPaths.length > 0 && pathMatches(rowPaths, paths)) return true;
    if (rowWorkstreams.some((workstream) => workstreams.has(workstream))) return true;
    if (rowSessions.some((session) => sessions.has(session))) return true;
    return false;
  });
}

export interface StorageCacheKeyInput {
  rootKind: 'global' | 'project';
  namespaces: readonly string[];
  disclosures: readonly string[];
  relevancePolicy: string;
  indexPolicy: string;
}

export function storageCacheKey(input: StorageCacheKeyInput): string {
  return sha256Text(
    canonicalJsonString({
      rootKind: input.rootKind,
      namespaces: canonicalSet(input.namespaces),
      disclosures: canonicalSet(input.disclosures),
      relevancePolicy: input.relevancePolicy,
      indexPolicy: input.indexPolicy,
    }),
  );
}

export type SharedWriterKind = 'global-shared' | 'global-personal' | 'project';

/**
 * Self-reported metadata never grants disclosure: `shared` requires the legal
 * global shared writer, and `deny` requires an explicit user/CI policy flag.
 */
export function assertDisclosurePolicy(
  namespace: MemoryNamespace,
  disclosure: MemoryDisclosure,
  writer: SharedWriterKind,
  { explicitDenyPolicy = false }: { explicitDenyPolicy?: boolean } = {},
): void {
  if (disclosure === 'shared') {
    if (namespace !== 'global:shared' || writer !== 'global-shared') {
      throw new Error('shared disclosure requires the explicit global shared writer');
    }
    return;
  }
  if (disclosure === 'deny' && !explicitDenyPolicy) {
    throw new Error('deny disclosure requires an explicit user or CI policy command');
  }
  if (namespace === 'global:shared' && writer !== 'global-shared') {
    throw new Error('global:shared namespace requires the explicit global shared writer');
  }
}
