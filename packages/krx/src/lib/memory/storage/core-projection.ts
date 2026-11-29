import type { SqliteConnection } from './driver/contracts.js';
import { documentReference } from './memory-identity.js';
import { boundedAll } from './storage-db.js';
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
  const rows = boundedAll<DocumentRow>(
    db,
    `SELECT * FROM memory_documents
     WHERE status IN ('active', 'blocked')
     ORDER BY namespace, memory_id LIMIT 4096`,
    [],
    4096,
  );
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
export function coreUnreachableDocuments(db: SqliteConnection): string[] {
  return (
    db
      .prepare(
        `SELECT memory_id FROM memory_documents
         WHERE status = 'active'
           AND memory_id NOT IN (SELECT memory_id FROM core_entries WHERE memory_id IS NOT NULL)
         ORDER BY memory_id LIMIT 256`,
      )
      .all() as Array<{ memory_id: string }>
  ).map((row) => row.memory_id);
}

/** Core document entries whose document is no longer active/blocked. */
export function staleCoreEntries(db: SqliteConnection): string[] {
  return (
    db
      .prepare(
        `SELECT reference FROM core_entries
         WHERE entry_kind = 'document'
           AND memory_id NOT IN (
             SELECT memory_id FROM memory_documents WHERE status IN ('active', 'blocked')
           )
         ORDER BY reference LIMIT 256`,
      )
      .all() as Array<{ reference: string }>
  ).map((row) => row.reference);
}
