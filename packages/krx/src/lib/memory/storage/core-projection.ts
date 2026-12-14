import type { SqliteConnection } from './driver/contracts.js';
import { documentReference } from './memory-identity.js';
import { boundedAll, countRows } from './storage-db.js';
import { StorageFailureError } from './storage-errors.js';
import type { DocumentRow } from './storage-rows.js';

/**
 * Derived Core projection (design §3.3.2/§4.2). `core_entries` is a rebuildable
 * projection of canonical metadata, never a second routable fact source and
 * never synced. Global Core routes User Profile and Shared Findings; project
 * Core routes active work, inputs, distilled memory and handoffs.
 */
type CoreSection =
  | 'User Profile'
  | 'Shared Findings'
  | 'Active Work'
  | 'Important Inputs'
  | 'Distilled Memory'
  | 'Recent Handoffs';

const sectionOrder: readonly CoreSection[] = [
  'User Profile',
  'Shared Findings',
  'Active Work',
  'Important Inputs',
  'Distilled Memory',
  'Recent Handoffs',
];

export interface CoreEntryRow {
  reference: string;
  entry_kind: 'document' | 'profile';
  memory_id: string | null;
  profile_key: string | null;
  namespace: string;
  section: string;
  rank: number;
  note: string;
  rebuilt_at: string;
}

function documentSection(row: DocumentRow): CoreSection {
  if (row.type === 'handoff' || row.kind === 'episode') return 'Recent Handoffs';
  if (row.kind === 'input') return 'Important Inputs';
  if (row.kind === 'distilled') return 'Distilled Memory';
  return 'Active Work';
}

/** Hard Core projection budget, aligned with the `memory check` document cap. */
const coreProjectionDocumentLimit = 10_000;
const coreProjectionPageSize = 1024;

/**
 * Full bounded keyset pagination: every active/blocked document enters Core,
 * or the rebuild fails closed before the metadata commit. A silent LIMIT would
 * leave documents unreachable while claiming a complete projection.
 */
function allCoreDocuments(db: SqliteConnection): DocumentRow[] {
  const total = countRows(db, 'memory_documents', "status IN ('active', 'blocked')");
  if (total > coreProjectionDocumentLimit) {
    throw new StorageFailureError(
      'storage-inconsistent',
      `Core projection exceeds its ${coreProjectionDocumentLimit} document budget: ${total}`,
    );
  }
  const rows: DocumentRow[] = [];
  let last: DocumentRow | undefined;
  for (;;) {
    const page = boundedAll<DocumentRow>(
      db,
      `SELECT * FROM memory_documents
       WHERE status IN ('active', 'blocked')
         ${last === undefined ? '' : 'AND (namespace, memory_id) > (?, ?)'}
       ORDER BY namespace, memory_id LIMIT ${coreProjectionPageSize}`,
      last === undefined ? [] : [last.namespace, last.memory_id],
      coreProjectionPageSize,
    );
    rows.push(...page);
    if (page.length < coreProjectionPageSize) return rows;
    last = page[page.length - 1];
  }
}

export function rebuildCoreProjection(db: SqliteConnection, now: string): void {
  db.exec('DELETE FROM core_entries');
  const insert = db.prepare(
    `INSERT INTO core_entries (
      reference, entry_kind, memory_id, profile_key, namespace, section, rank, note, rebuilt_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const profileCount = (
    db.prepare('SELECT COUNT(*) AS total FROM profile_entries').get() as { total: number }
  ).total;
  if (profileCount > 0) {
    insert.run(
      'memory:profile',
      'profile',
      null,
      'current-profile',
      'global',
      'User Profile',
      0,
      '当前用户画像',
      now,
    );
  }
  const rows = allCoreDocuments(db);
  const grouped = new Map<CoreSection, DocumentRow[]>();
  for (const row of rows) {
    const section: CoreSection =
      row.namespace === 'global:shared' ? 'Shared Findings' : documentSection(row);
    const bucket = grouped.get(section) ?? [];
    bucket.push(row);
    grouped.set(section, bucket);
  }
  for (const section of sectionOrder) {
    const bucket = (grouped.get(section) ?? []).sort(
      (left, right) =>
        (left.status === 'blocked' ? 0 : 1) - (right.status === 'blocked' ? 0 : 1) ||
        right.updated_at.localeCompare(left.updated_at) ||
        left.memory_id.localeCompare(right.memory_id),
    );
    const sectionBase = sectionOrder.indexOf(section) * 1000;
    for (const [index, row] of bucket.entries()) {
      insert.run(
        documentReference(row.body_path),
        'document',
        row.memory_id,
        null,
        row.namespace,
        section,
        sectionBase + index + 1,
        row.title.slice(0, 200),
        now,
      );
    }
  }
}

export function readCoreEntries(db: SqliteConnection, limit = 256): CoreEntryRow[] {
  return boundedAll<CoreEntryRow>(
    db,
    'SELECT * FROM core_entries ORDER BY rank, reference LIMIT ?',
    [limit],
    limit,
  );
}

/**
 * Post-commit Core reachability gate shared by the write check and recovery:
 * an active/blocked document must stay routable through the derived Core
 * before an operation may be marked committed or its pre-image removed.
 */
export function committedCoreReachabilityIssues(
  db: SqliteConnection,
  memoryId: string,
  status: string,
): string[] {
  if (status !== 'active' && status !== 'blocked') return [];
  const reachable = db
    .prepare('SELECT reference FROM core_entries WHERE memory_id = ? LIMIT 1')
    .get(memoryId);
  return reachable ? [] : [`Committed document is not core-reachable: ${memoryId}`];
}

/** Deterministic read-only Core text for budget reporting; never written to disk. */
export function renderCoreText(entries: readonly CoreEntryRow[]): string {
  const lines: string[] = [];
  let section = '';
  for (const entry of [...entries].sort((left, right) => left.rank - right.rank)) {
    if (entry.section !== section) {
      section = entry.section;
      lines.push(`## ${section}`, '');
    }
    lines.push(`- ${entry.note}；${entry.reference}`);
  }
  return lines.length === 0 ? '' : `${lines.join('\n')}\n`;
}

/** Active documents missing from the derived Core (reachability contract). */
const coreUnreachableWhere = `status IN ('active', 'blocked')
  AND memory_id NOT IN (SELECT memory_id FROM core_entries WHERE memory_id IS NOT NULL)`;
const staleCoreWhere = `entry_kind = 'document'
  AND memory_id NOT IN (
    SELECT memory_id FROM memory_documents WHERE status IN ('active', 'blocked')
  )`;

/** Hard Core drift budget, aligned with the check/maintenance document cap. */
const coreDriftScanLimit = 10_000;
const coreDriftPageSize = 1024;

/**
 * Unique-key keyset pagination over a drift predicate. A single LIMIT page
 * would silently drop drift beyond the first page while claiming a complete
 * reachability report.
 */
function coreDriftIds<Key extends 'memory_id' | 'reference'>(
  db: SqliteConnection,
  table: 'memory_documents' | 'core_entries',
  column: Key,
  where: string,
): string[] {
  const ids: string[] = [];
  let last: string | undefined;
  while (ids.length < coreDriftScanLimit) {
    const pageSize = Math.min(coreDriftPageSize, coreDriftScanLimit - ids.length);
    const page = boundedAll<Record<Key, string>>(
      db,
      `SELECT ${column} FROM ${table} WHERE ${where}
       ${last === undefined ? '' : `AND ${column} > ?`}
       ORDER BY ${column} LIMIT ?`,
      last === undefined ? [pageSize] : [last, pageSize],
      pageSize,
    );
    const lastRow = page[page.length - 1];
    if (lastRow === undefined) break;
    for (const row of page) ids.push(row[column]);
    last = lastRow[column];
  }
  return ids;
}

export function coreUnreachableDocuments(db: SqliteConnection): string[] {
  return coreDriftIds(db, 'memory_documents', 'memory_id', coreUnreachableWhere);
}

/** Exact unreachable total; callers compare it against the bounded id list. */
export function coreUnreachableTotal(db: SqliteConnection): number {
  return countRows(db, 'memory_documents', coreUnreachableWhere);
}

/** Core document entries whose document is no longer active/blocked. */
export function staleCoreEntries(db: SqliteConnection): string[] {
  return coreDriftIds(db, 'core_entries', 'reference', staleCoreWhere);
}

/** Exact stale-entry total; callers compare it against the bounded list. */
export function staleCoreTotal(db: SqliteConnection): number {
  return countRows(db, 'core_entries', staleCoreWhere);
}
