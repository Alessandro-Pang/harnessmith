import type { Runtime } from '../../../types.js';
import type { WorkflowRelationReport } from '../../contract/workflow-relations.js';
import type { MemoryScopeOptions } from '../project/memory-scope.js';
import {
  coreUnreachableDocuments,
  coreUnreachableTotal,
  staleCoreEntries,
  staleCoreTotal,
} from '../storage/core-projection.js';
import {
  type StorageRepairPlan,
  storageRepairPlan,
} from '../storage/recovery/storage-repair-plan.js';
import { resolveStorageScope, withStorageRead } from '../storage/storage-transaction.js';
import {
  duplicateTitles,
  scanAllDocuments,
  scanLifecycle,
  supersessionCycles,
} from './memory-maintenance-scan.js';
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
  scan: { status: 'complete' | 'truncated'; documentsExamined: number };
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
  /** Read-only storage repair coverage (missing bodies, digest drift, pending ops). */
  storageRepair: StorageRepairPlan;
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
  scopeInput: string | undefined,
  {
    today,
    readRelations,
    scopeOptions = {},
  }: {
    today: string;
    readRelations: (runtime: Runtime, scopeInput: string | undefined) => WorkflowRelationReport;
    scopeOptions?: MemoryScopeOptions;
  },
): MemoryMaintenanceReport {
  const scope = resolveStorageScope(runtime, scopeInput, scopeOptions);
  const relations = readRelations(runtime, scopeInput);
  // Maintenance must not ignore a broken store: cover the missing-body / digest
  // drift / pending-operation repair plan alongside the lifecycle candidates.
  const storageRepair = storageRepairPlan(runtime, scopeInput, scopeOptions);
  return withStorageRead(
    runtime,
    scopeInput,
    (db) => {
      const { rows, total } = scanAllDocuments(db);
      const unindexed = coreUnreachableDocuments(db);
      const staleCore = staleCoreEntries(db);
      // Exact drift totals keep scan.status honest even when a drift list hits
      // its bounded page budget; a truncated drift scan is never "complete".
      const unreachableTotal = coreUnreachableTotal(db);
      const staleTotal = staleCoreTotal(db);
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
        totalDocuments: total,
        scan: {
          status:
            rows.length < total ||
            unindexed.length < unreachableTotal ||
            staleCore.length < staleTotal
              ? 'truncated'
              : 'complete',
          documentsExamined: rows.length,
        },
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
        storageRepair,
      };
    },
    scopeOptions,
  );
}
