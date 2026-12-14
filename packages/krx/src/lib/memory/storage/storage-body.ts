import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { readBoundedRegularFile } from '../../filesystem/bounded-file.js';
import { documentContentDigest, parseBodyDocument } from './memory-digest.js';
import { bodyPathMatchesIdentity, type MemoryNamespace } from './memory-identity.js';
import { boundedAll, countRows, storageQueryRowLimit } from './storage-db.js';
import { assertManagedRegularFile } from './storage-layout.js';
import {
  type DocumentRow,
  metadataWithSourceRefs,
  metadataWithSources,
  readDocumentRow,
} from './storage-rows.js';

export const maximumStorageBodyBytes = 2 * 1024 * 1024;

export function readStorageBody(
  root: string,
  bodyPath: string,
  onBytes?: (bytes: number) => void,
): string {
  const path = join(root, bodyPath);
  assertManagedRegularFile(root, path, 'Memory body');
  const read = readBoundedRegularFile(path, {
    maxBytes: maximumStorageBodyBytes,
    subject: 'Memory body',
  });
  onBytes?.(read.bytes);
  return read.content;
}

/**
 * Pure DB↔body identity/digest verification over an already-read body. The
 * canonical body path, the unique schema 2 frontmatter memoryId and the
 * recomputed contentDigest (shared metadata + source refs + narrative body)
 * must all agree with the DB row. Tampered or corrupt bodies fail closed here;
 * search scan and index refresh share this gate so a drifted body never matches
 * and is never indexed as fresh.
 */
export function documentBodyIssues(
  row: DocumentRow,
  sourceRefs: readonly string[],
  content: string,
): string[] {
  const issues: string[] = [];
  let canonical = false;
  try {
    canonical = bodyPathMatchesIdentity(
      row.body_path,
      row.namespace as MemoryNamespace,
      row.memory_id,
    );
  } catch {
    canonical = false;
  }
  if (!canonical) issues.push(`Non-canonical body path: ${row.body_path}`);
  let parsed: ReturnType<typeof parseBodyDocument>;
  try {
    parsed = parseBodyDocument(content, `Memory body ${row.body_path}`);
  } catch (error) {
    issues.push(`Invalid memory body ${row.body_path}: ${String(error)}`);
    return issues;
  }
  if (parsed.memoryId !== row.memory_id) {
    issues.push(`Body identity mismatch: ${row.body_path}`);
  }
  try {
    const metadata = metadataWithSourceRefs(row, sourceRefs);
    const digest = documentContentDigest(metadata, parsed.body);
    if (digest !== row.content_digest) {
      issues.push(`Body contentDigest mismatch: ${row.body_path}`);
    }
  } catch (error) {
    issues.push(`Invalid memory metadata ${row.memory_id}: ${String(error)}`);
  }
  return issues;
}

/** Scoped DB↔body consistency check used by writeValidated and recover. */
export function documentConsistencyIssues(
  db: Parameters<typeof readDocumentRow>[0],
  root: string,
  memoryId: string,
  onBytes?: (bytes: number) => void,
): string[] {
  const row = readDocumentRow(db, memoryId);
  if (!row) return [`Missing memory_documents row: ${memoryId}`];
  const path = join(root, row.body_path);
  if (!existsSync(path)) {
    return [`Missing memory body: ${row.body_path}`];
  }
  let content: string;
  try {
    content = readStorageBody(root, row.body_path, onBytes);
  } catch (error) {
    return [`Unreadable memory body ${row.body_path}: ${String(error)}`];
  }
  return documentBodyIssues(row, metadataWithSources(db, row).sourceRefs, content);
}

export interface StorageBodyConsistency {
  issues: string[];
  inconsistentMemoryIds: string[];
  examined: number;
  /** Document total at check time; `examined === total` means full coverage. */
  total: number;
  /** False when the row or byte budget stopped the walk before the whole store. */
  complete: boolean;
  /** Bytes actually read from Memory bodies during the walk. */
  bytesRead: number;
  /** True when the aggregate byte budget stopped the walk. */
  byteBudgetExhausted: boolean;
}

/**
 * Whole-store consistency budget, aligned with `memory check`'s document limit.
 * Pages stay bounded by storageQueryRowLimit; only the aggregate walk is capped.
 */
const storageBodyConsistencyRowBudget = 10_000;

export interface DocumentRowWalk {
  examined: number;
  /** Document total at walk time; `examined === total` means full coverage. */
  total: number;
  /** False when the row budget stopped the walk before the whole store. */
  complete: boolean;
}

/**
 * Bounded keyset walk over `memory_documents` in `memory_id` order. Shared by
 * the aggregate consistency check and `memory check`'s per-document stages so
 * every consumer pages identically (storageQueryRowLimit pages) and discloses an
 * exhausted aggregate budget as `complete:false` instead of faking coverage.
 * Callers must not report a healthy store when `complete` is false.
 */
export function walkDocumentRows(
  db: Parameters<typeof readDocumentRow>[0],
  visit: (row: DocumentRow) => void,
  {
    rowBudget = storageBodyConsistencyRowBudget,
    shouldStop,
  }: { rowBudget?: number; shouldStop?: () => boolean } = {},
): DocumentRowWalk {
  if (!Number.isInteger(rowBudget) || rowBudget < 0) {
    throw new Error(`Invalid storage body consistency row budget: ${rowBudget}`);
  }
  const total = countRows(db, 'memory_documents');
  let examined = 0;
  let after: string | undefined;
  while (examined < rowBudget && examined < total) {
    if (shouldStop?.()) break;
    const pageSize = Math.min(storageQueryRowLimit, rowBudget - examined, total - examined);
    const rows =
      after === undefined
        ? boundedAll<DocumentRow>(
            db,
            'SELECT * FROM memory_documents ORDER BY memory_id LIMIT ?',
            [pageSize],
            pageSize,
          )
        : boundedAll<DocumentRow>(
            db,
            'SELECT * FROM memory_documents WHERE memory_id > ? ORDER BY memory_id LIMIT ?',
            [after, pageSize],
            pageSize,
          );
    if (rows.length === 0) break;
    let visited = 0;
    for (const row of rows) {
      // The stop predicate is checked per row so an aggregate byte budget cannot
      // overshoot by a whole page of bodies.
      if (shouldStop?.()) break;
      visit(row);
      visited += 1;
    }
    examined += visited;
    after = rows[rows.length - 1]?.memory_id;
    if (visited < rows.length) break;
    if (rows.length < pageSize) break;
  }
  return { examined, total, complete: examined === total };
}

/**
 * Aggregate DB↔body consistency check shared by `memory check`, bootstrap and
 * `memory status`. A managed layout is not automatically healthy: any missing
 * body or identity/digest drift is reported here so the callers can fail closed
 * (valid:false) and stop recommending the drifted documents. The walk uses
 * bounded keyset pages over memory_id so documents beyond the first page are
 * examined too; when the row budget is exhausted the result is explicitly
 * incomplete (`complete:false`) and callers must not report a healthy store.
 */
export function storageBodyConsistency(
  db: Parameters<typeof readDocumentRow>[0],
  root: string,
  {
    rowBudget = storageBodyConsistencyRowBudget,
    byteBudget,
  }: { rowBudget?: number; byteBudget?: number } = {},
): StorageBodyConsistency {
  const issues: string[] = [];
  const inconsistentMemoryIds: string[] = [];
  let bytesRead = 0;
  let byteBudgetExhausted = false;
  const walk = walkDocumentRows(
    db,
    (row) => {
      const problems = documentConsistencyIssues(db, root, row.memory_id, (bytes) => {
        bytesRead += bytes;
      });
      if (problems.length > 0) {
        issues.push(...problems);
        inconsistentMemoryIds.push(row.memory_id);
      }
      if (byteBudget !== undefined && bytesRead >= byteBudget) byteBudgetExhausted = true;
    },
    { rowBudget, shouldStop: () => byteBudgetExhausted },
  );
  return {
    issues,
    inconsistentMemoryIds,
    examined: walk.examined,
    total: walk.total,
    // An exhausted byte budget is disclosed as incomplete even when the walk
    // happened to reach the last row: the advertised budget was breached.
    complete: walk.complete && !byteBudgetExhausted,
    bytesRead,
    byteBudgetExhausted,
  };
}
