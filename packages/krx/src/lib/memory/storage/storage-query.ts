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
export interface DocumentKeyset {
  updatedAt: string;
  memoryId: string;
}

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
function countDocumentRows(db: SqliteConnection, options: DocumentQueryOptions): number {
  const { namespaces, disclosures = ['project', 'shared'] } = options;
  if (namespaces.length === 0 || disclosures.length === 0) return 0;
  const { clause, params } = documentFilter(options);
  const row = db
    .prepare(`SELECT COUNT(*) AS total FROM memory_documents WHERE ${clause}`)
    .get(...params) as { total: number } | undefined;
  return row?.total ?? 0;
}

/** Opaque keyset cursor for `memory list` pagination. */
function encodeDocumentCursor(keyset: DocumentKeyset): string {
  return Buffer.from(JSON.stringify(keyset), 'utf8').toString('base64url');
}

export function decodeDocumentCursor(cursor: string): DocumentKeyset {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
  } catch {
    throw new Error('Invalid memory list cursor');
  }
  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    typeof (parsed as DocumentKeyset).updatedAt !== 'string' ||
    typeof (parsed as DocumentKeyset).memoryId !== 'string'
  ) {
    throw new Error('Invalid memory list cursor');
  }
  const { updatedAt, memoryId } = parsed as DocumentKeyset;
  return { updatedAt, memoryId };
}

interface DocumentListItem {
  path: string;
  kind: string;
  status: string;
  updated: string;
  title: string;
}

export interface DocumentPage {
  documents: DocumentListItem[];
  total: number;
  truncated: boolean;
  nextCursor: string | null;
}

/** One bounded list page with an explicit total/truncation contract (no silent cut). */
export function queryDocumentPage(
  db: SqliteConnection,
  options: DocumentQueryOptions,
): DocumentPage {
  const rows = queryDocumentRows(db, options);
  const last = rows[rows.length - 1];
  const keyset =
    last === undefined ? undefined : { updatedAt: last.updated_at, memoryId: last.memory_id };
  const truncated =
    keyset !== undefined && countDocumentRows(db, { ...options, after: keyset }) > 0;
  return {
    documents: rows.map((row) => ({
      path: row.body_path,
      kind: row.kind,
      status: row.status,
      updated: row.updated_at,
      title: row.title,
    })),
    total: countDocumentRows(db, options),
    truncated,
    nextCursor: truncated && keyset !== undefined ? encodeDocumentCursor(keyset) : null,
  };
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
