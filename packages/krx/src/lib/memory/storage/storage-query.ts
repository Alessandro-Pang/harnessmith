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
import { canonicalJsonString, canonicalSet, sha256Text } from './canonical-json.js';
import type { MemoryDisclosure, MemoryDocumentStatus } from './memory-digest.js';
import type { MemoryNamespace } from './memory-identity.js';
import type { DocumentRow } from './storage-rows.js';

// Query responsibilities live in sibling modules; these re-exports keep the
// historical `storage-query.js` import surface unchanged.
export { type DocumentKeyset, decodeDocumentCursor } from './storage-cursor.js';
export { querySemanticDuplicateIds } from './storage-duplicate-query.js';
export { type DocumentPage, queryDocumentPage } from './storage-page.js';
export { type DocumentQueryOptions, queryDocumentRows } from './storage-query-filter.js';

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
