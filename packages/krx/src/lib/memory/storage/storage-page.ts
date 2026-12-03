import type { SqliteConnection } from './driver/contracts.js';
import { encodeDocumentCursor } from './storage-cursor.js';
import {
  countDocumentRows,
  type DocumentQueryOptions,
  queryDocumentRows,
} from './storage-query-filter.js';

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
