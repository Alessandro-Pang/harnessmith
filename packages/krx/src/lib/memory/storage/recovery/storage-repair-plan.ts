import type { Runtime } from '../../../../types.js';
import type { MemoryScopeOptions } from '../../project/memory-scope.js';
import { documentConsistencyIssues } from '../storage-body.js';
import { boundedAll, storageQueryRowLimit } from '../storage-db.js';
import type { DocumentRow } from '../storage-rows.js';
import { resolveStorageScope, withStorageRead } from '../storage-transaction.js';
import { pendingStorageOperations, type StorageOperationRow } from '../write/write-journal.js';

/**
 * Read-only storage repair discovery (design §3.3.4). There is still no generic
 * repair/clean command: this module only produces a precise, reversible repair
 * PLAN and a discoverable list of recorded operations. Applying anything stays
 * behind the explicit `memory recover --operation <id>` owner. A missing body is
 * never silently recreated.
 */
export interface StorageOperationSummary {
  operationId: string;
  phase: string;
  memoryId: string;
  bodyPath: string;
  namespace: string;
}

interface StorageRepairCandidate {
  id: string;
  reasonCode:
    | 'missing-body'
    | 'body-digest-drift'
    | 'body-identity-mismatch'
    | 'unreadable-body'
    | 'recovery-required';
  memoryId?: string;
  operationId?: string;
  bodyPath?: string;
  suggestedAction: string;
  risk: 'low' | 'medium' | 'high';
  reversible: boolean;
  evidence: string[];
}

export interface StorageRepairPlan {
  version: 1;
  mode: 'report-only';
  root: string;
  storageState: 'managed' | 'recovery-required';
  candidates: StorageRepairCandidate[];
  pendingOperations: StorageOperationSummary[];
  summary: { result: 'none' | 'candidates'; totalCandidates: number };
}

function summarize(operation: StorageOperationRow): StorageOperationSummary {
  return {
    operationId: operation.operation_id,
    phase: operation.phase,
    memoryId: operation.memory_id,
    bodyPath: operation.body_path,
    namespace: operation.namespace,
  };
}

function bodyReasonCode(issue: string): StorageRepairCandidate['reasonCode'] {
  if (issue.startsWith('Missing memory body')) return 'missing-body';
  if (issue.startsWith('Unreadable memory body')) return 'unreadable-body';
  if (issue.includes('contentDigest mismatch')) return 'body-digest-drift';
  if (issue.includes('identity mismatch')) return 'body-identity-mismatch';
  return 'unreadable-body';
}

/** Read-only list of recorded storage operations (the recoverable scene). */
export function listStorageOperationsForScope(
  runtime: Runtime,
  scopeInput: string | undefined,
  scopeOptions: MemoryScopeOptions = {},
): { root: string; operations: StorageOperationSummary[]; pending: StorageOperationSummary[] } {
  const scope = resolveStorageScope(runtime, scopeInput, scopeOptions);
  return withStorageRead(
    runtime,
    scopeInput,
    (db) => {
      const rows = boundedAll<StorageOperationRow>(
        db,
        'SELECT * FROM storage_operations ORDER BY created_at, operation_id LIMIT 1024',
        [],
        1024,
      );
      return {
        root: scope.root,
        operations: rows.map(summarize),
        pending: pendingStorageOperations(db).map(summarize),
      };
    },
    scopeOptions,
  );
}

/** Read-only, reversible repair plan for one managed root; never applies anything. */
export function storageRepairPlan(
  runtime: Runtime,
  scopeInput: string | undefined,
  scopeOptions: MemoryScopeOptions = {},
): StorageRepairPlan {
  const scope = resolveStorageScope(runtime, scopeInput, scopeOptions);
  const scopeLabel = scopeInput ?? '.';
  return withStorageRead(
    runtime,
    scopeInput,
    (db) => {
      const pending = pendingStorageOperations(db);
      const pendingByMemory = new Map(pending.map((operation) => [operation.memory_id, operation]));
      const rows = boundedAll<DocumentRow>(
        db,
        'SELECT * FROM memory_documents ORDER BY memory_id LIMIT ?',
        [storageQueryRowLimit],
        storageQueryRowLimit,
      );
      const candidates: StorageRepairCandidate[] = [];
      for (const row of rows) {
        const issues = documentConsistencyIssues(db, scope.root, row.memory_id);
        if (issues.length === 0) continue;
        const reasonCode = bodyReasonCode(issues[0] ?? '');
        const related = pendingByMemory.get(row.memory_id);
        const suggestedAction = related
          ? `krx memory recover ${scopeLabel} --operation ${related.operation_id}`
          : reasonCode === 'missing-body'
            ? `Restore the body from the project backup (krx backup restore); the body is not auto-recreated`
            : `krx memory recover-list ${scopeLabel} then restore the recorded pre-image; do not auto-rewrite the body`;
        candidates.push({
          id: `storage-repair:${reasonCode}:${row.memory_id}`,
          reasonCode,
          memoryId: row.memory_id,
          bodyPath: row.body_path,
          ...(related ? { operationId: related.operation_id } : {}),
          suggestedAction,
          risk: 'high',
          reversible: Boolean(related),
          evidence: issues,
        });
      }
      for (const operation of pending) {
        candidates.push({
          id: `storage-repair:recovery-required:${operation.operation_id}`,
          reasonCode: 'recovery-required',
          operationId: operation.operation_id,
          memoryId: operation.memory_id,
          bodyPath: operation.body_path,
          suggestedAction: `krx memory recover ${scopeLabel} --operation ${operation.operation_id}`,
          risk: 'medium',
          reversible: true,
          evidence: [`operation ${operation.operation_id} is ${operation.phase}`],
        });
      }
      candidates.sort((a, b) => a.id.localeCompare(b.id));
      return {
        version: 1,
        mode: 'report-only',
        root: scope.root,
        storageState: pending.length > 0 ? 'recovery-required' : 'managed',
        candidates,
        pendingOperations: pending.map(summarize),
        summary: {
          result: candidates.length > 0 ? 'candidates' : 'none',
          totalCandidates: candidates.length,
        },
      };
    },
    scopeOptions,
  );
}
