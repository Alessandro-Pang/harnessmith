import type { SqliteConnection } from '../storage/driver/contracts.js';
import { boundedAll, countRows, storageQueryRowLimit } from '../storage/storage-db.js';
import type { DocumentRow } from '../storage/storage-rows.js';

/** Bounded read-only scans behind the maintenance report (never repairs). */
export function supersessionCycles(db: SqliteConnection): string[][] {
  const edges = new Map<string, string>();
  const rows = boundedAll<{ source_memory_id: string; target_memory_id: string }>(
    db,
    `SELECT source_memory_id, target_memory_id FROM memory_links
     WHERE relation = 'superseded-by' ORDER BY source_memory_id LIMIT 4096`,
    [],
    4096,
  );
  for (const row of rows) edges.set(row.source_memory_id, row.target_memory_id);
  const cycles: string[][] = [];
  const visited = new Set<string>();
  for (const start of edges.keys()) {
    if (visited.has(start)) continue;
    const path: string[] = [];
    const index = new Map<string, number>();
    let current: string | undefined = start;
    while (current !== undefined && !visited.has(current)) {
      if (index.has(current)) {
        cycles.push(path.slice(index.get(current)));
        break;
      }
      index.set(current, path.length);
      path.push(current);
      current = edges.get(current);
    }
    for (const node of path) visited.add(node);
  }
  return cycles.map((cycle) => [...cycle].sort()).sort((a, b) => a.join().localeCompare(b.join()));
}

export function duplicateTitles(
  rows: readonly DocumentRow[],
): Array<{ title: string; memoryIds: string[] }> {
  const byTitle = new Map<string, string[]>();
  for (const row of rows) {
    if (!['active', 'blocked'].includes(row.status)) continue;
    const title = row.title.trim().toLowerCase();
    if (!title) continue;
    byTitle.set(title, [...(byTitle.get(title) ?? []), row.memory_id]);
  }
  return [...byTitle.entries()]
    .filter(([, ids]) => ids.length > 1)
    .map(([title, memoryIds]) => ({ title, memoryIds: memoryIds.sort() }))
    .sort((a, b) => a.title.localeCompare(b.title));
}

export function scanLifecycle(
  rows: readonly DocumentRow[],
  today: string,
): { expiredWorking: string[]; closed: string[]; activeInputCount: number } {
  const expiredWorking: string[] = [];
  const closed: string[] = [];
  let activeInputCount = 0;
  for (const row of rows) {
    const active = ['active', 'blocked'].includes(row.status);
    if (active && row.kind === 'input') activeInputCount += 1;
    if (active && row.kind === 'working' && row.expires_at !== null && row.expires_at < today) {
      expiredWorking.push(row.memory_id);
    }
    if (['complete', 'superseded'].includes(row.status)) closed.push(row.memory_id);
  }
  return { expiredWorking, closed, activeInputCount };
}

/** Hard lifecycle scan cap, aligned with the `memory check` document budget. */
const maintenanceScanLimit = 10_000;

/**
 * Bounded keyset pagination over every document. A single LIMIT page would
 * silently drop drift beyond the first page while claiming a complete scan.
 */
export function scanAllDocuments(db: SqliteConnection): { rows: DocumentRow[]; total: number } {
  const total = countRows(db, 'memory_documents');
  const budget = Math.min(total, maintenanceScanLimit);
  const rows: DocumentRow[] = [];
  let last: DocumentRow | undefined;
  while (rows.length < budget) {
    const pageSize = Math.min(storageQueryRowLimit, budget - rows.length);
    const page = boundedAll<DocumentRow>(
      db,
      `SELECT * FROM memory_documents
       ${last === undefined ? '' : 'WHERE memory_id > ?'}
       ORDER BY memory_id LIMIT ?`,
      last === undefined ? [pageSize] : [last.memory_id, pageSize],
      pageSize,
    );
    if (page.length === 0) break;
    rows.push(...page);
    last = page[page.length - 1];
  }
  return { rows, total };
}
