import type { Runtime } from '../../../types.js';
import type { WorkflowRelationReport } from '../../contract/workflow-relations.js';
import { coreUnreachableDocuments, staleCoreEntries } from '../storage/core-projection.js';
import type { SqliteConnection } from '../storage/driver/contracts.js';
import { boundedAll, storageQueryRowLimit } from '../storage/storage-db.js';
import type { DocumentRow } from '../storage/storage-rows.js';
import { resolveStorageScope, withStorageRead } from '../storage/storage-transaction.js';
import {
  type SourceMaintenanceReport,
  sourceMaintenanceReport,
} from './memory-source-maintenance.js';

/**
 * Schema 2 synchronous maintenance (design §4.3.3). Report-only: it reads the
 * managed SQLite store and the device-local verification records, and emits
 * typed candidates with stable reasonCodes. It never repairs, closes, archives
 * or deletes; those stay behind the explicit typed lifecycle commands.
 */
interface MemoryMaintenanceCandidate {
  id: string;
  memoryId: string;
  category: 'lifecycle' | 'source-verification' | 'core-reachability' | 'supersession';
  reasonCode: string;
  outcome: 'proposed' | 'inconclusive';
  suggestedAction: 'archive' | 'close' | 'reverify' | 'inspect-source' | 'review';
  risk: 'low' | 'medium' | 'high';
  evidence: string[];
}

export interface MemoryMaintenanceReport {
  version: 2;
  mode: 'report-only';
  root: string;
  namespace: string;
  totalDocuments: number;
  scan: { status: 'complete'; documentsExamined: number };
  execution: { status: 'succeeded'; reasonCode: 'report-generated' };
  mutation: { status: 'unchanged'; reasonCode: 'report-only' };
  summary: { result: 'none' | 'candidates'; totalCandidates: number };
  candidates: MemoryMaintenanceCandidate[];
  sourceVerification: SourceMaintenanceReport;
  unindexed: string[];
  expiredWorking: string[];
  closed: string[];
  duplicateTitles: Array<{ title: string; memoryIds: string[] }>;
  supersessionCycles: string[][];
  staleCoreEntries: string[];
  activeInputCount: number;
  relations: WorkflowRelationReport;
}

function lifecycleCandidate(
  memoryId: string,
  category: MemoryMaintenanceCandidate['category'],
  reasonCode: string,
  suggestedAction: MemoryMaintenanceCandidate['suggestedAction'],
  risk: MemoryMaintenanceCandidate['risk'],
  evidence: string[],
): MemoryMaintenanceCandidate {
  return {
    id: `${category}:${reasonCode}:${memoryId}`,
    memoryId,
    category,
    reasonCode,
    outcome: 'proposed',
    suggestedAction,
    risk,
    evidence,
  };
}

function supersessionCycles(db: SqliteConnection): string[][] {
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

function duplicateTitles(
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

function scanLifecycle(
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

function buildCandidates(input: {
  expiredWorking: string[];
  closed: string[];
  unindexed: string[];
  cycles: string[][];
  source: SourceMaintenanceReport;
}): MemoryMaintenanceCandidate[] {
  const candidates: MemoryMaintenanceCandidate[] = [];
  for (const memoryId of input.expiredWorking) {
    candidates.push(
      lifecycleCandidate(memoryId, 'lifecycle', 'expired-working', 'archive', 'low', [
        'working memory past expires_at',
      ]),
    );
  }
  for (const memoryId of input.closed) {
    candidates.push(
      lifecycleCandidate(memoryId, 'lifecycle', 'closed-not-archived', 'archive', 'low', [
        'status is complete or superseded',
      ]),
    );
  }
  for (const memoryId of input.unindexed) {
    candidates.push(
      lifecycleCandidate(memoryId, 'core-reachability', 'core-unreachable', 'review', 'medium', [
        'active document missing from derived Core',
      ]),
    );
  }
  for (const cycle of input.cycles) {
    for (const memoryId of cycle) {
      candidates.push(
        lifecycleCandidate(memoryId, 'supersession', 'supersession-cycle', 'review', 'high', [
          `cycle: ${cycle.join(' -> ')}`,
        ]),
      );
    }
  }
  for (const item of input.source.candidates) {
    candidates.push({
      id: item.id,
      memoryId: item.memoryId,
      category: 'source-verification',
      reasonCode: item.reasonCode,
      outcome: item.outcome,
      suggestedAction: item.suggestedAction,
      risk: item.risk,
      evidence: item.evidence,
    });
  }
  return candidates.sort((a, b) => a.id.localeCompare(b.id));
}

export function memoryMaintenanceReport(
  runtime: Runtime,
  scopeInput: string,
  {
    today,
    readRelations,
  }: {
    today: string;
    readRelations: (runtime: Runtime, scopeInput: string) => WorkflowRelationReport;
  },
): MemoryMaintenanceReport {
  const scope = resolveStorageScope(runtime, scopeInput);
  const relations = readRelations(runtime, scopeInput);
  return withStorageRead(runtime, scopeInput, (db) => {
    const rows = boundedAll<DocumentRow>(
      db,
      'SELECT * FROM memory_documents ORDER BY memory_id LIMIT ?',
      [storageQueryRowLimit],
      storageQueryRowLimit,
    );
    const unindexed = coreUnreachableDocuments(db);
    const staleCore = staleCoreEntries(db);
    const { expiredWorking, closed, activeInputCount } = scanLifecycle(rows, today);
    const cycles = supersessionCycles(db);
    const source = sourceMaintenanceReport({
      stateRoot: runtime.stateRoot,
      root: scope.root,
      db,
      namespace: scope.namespace,
      identity: { projectId: scope.context.projectId, workspaceId: scope.context.workspaceId },
      projectRoot: scope.context.projectRoot,
    });
    const candidates = buildCandidates({ expiredWorking, closed, unindexed, cycles, source });
    return {
      version: 2,
      mode: 'report-only',
      root: scope.root,
      namespace: scope.namespace,
      totalDocuments: rows.length,
      scan: { status: 'complete', documentsExamined: rows.length },
      execution: { status: 'succeeded', reasonCode: 'report-generated' },
      mutation: { status: 'unchanged', reasonCode: 'report-only' },
      summary: {
        result: candidates.length > 0 ? 'candidates' : 'none',
        totalCandidates: candidates.length,
      },
      candidates,
      sourceVerification: source,
      unindexed: unindexed.sort(),
      expiredWorking: expiredWorking.sort(),
      closed: closed.sort(),
      duplicateTitles: duplicateTitles(rows),
      supersessionCycles: cycles,
      staleCoreEntries: staleCore.sort(),
      activeInputCount,
      relations,
    };
  });
}
