import type { Runtime } from '../../../types.js';
import { profileCapacity } from '../profile/profile-store.js';
import { openStorageDb } from '../storage/storage-db.js';
import { detectStorageLayout } from '../storage/storage-layout.js';
import { resolveStorageScope } from '../storage/storage-transaction.js';
import { pendingStorageOperations } from '../storage/write/write-validated.js';
import { type CaptureEvent, readCaptureEventWindow } from './capture-events.js';
import { dbStatistics, type StorageStatistics } from './capture-status-db.js';

/**
 * Read-only `memory status --json` (WP2 T02-11). Event statistics come from the
 * device stream and stay queryable when the DB is corrupt, uninitialized,
 * occupied or recovery-pending. Document/profile/Core totals come from the
 * canonical tables when readable.
 */
export interface MemoryStatusReport {
  version: 2;
  root: string;
  storageState:
    | 'managed'
    | 'uninitialized'
    | 'layout-occupied'
    | 'unsupported-schema'
    | 'recovery-required'
    | 'db-corrupt';
  discoveryRuns: number;
  candidatesDiscovered: number;
  candidatesProposed: number;
  candidatesWritten: number;
  candidatesSkipped: number;
  candidatesFailed: number;
  candidatesUnchanged: number;
  skipReasons: Record<string, number>;
  failureReasons: Record<string, number>;
  documentsByKind: Record<string, number>;
  documentsByStatus: Record<string, number>;
  documentsByVerification: Record<string, number>;
  profileDimensions: number;
  profileCapacity: { used: number; limit: number };
  coreReachable: { reachable: number; active: number };
  unindexedDocuments: number;
  /** Honest coverage of the per-document verification annotation. */
  verificationWindow: { assessed: number; total: number; truncated: boolean };
  captureWindow: { since: string | null; truncated: boolean };
  lastCaptureAt: string | null;
  diagnosticsReasonCode?: 'capture-diagnostics-unavailable';
}

interface EventStatistics {
  discoveryRuns: number;
  candidatesDiscovered: number;
  candidatesProposed: number;
  candidatesWritten: number;
  candidatesSkipped: number;
  candidatesFailed: number;
  candidatesUnchanged: number;
  skipReasons: Record<string, number>;
  failureReasons: Record<string, number>;
}

function eventStatistics(events: readonly CaptureEvent[]): EventStatistics {
  const stats: EventStatistics = {
    discoveryRuns: 0,
    candidatesDiscovered: 0,
    candidatesProposed: 0,
    candidatesWritten: 0,
    candidatesSkipped: 0,
    candidatesFailed: 0,
    candidatesUnchanged: 0,
    skipReasons: {},
    failureReasons: {},
  };
  const runIds = new Set<string>();
  for (const event of events) {
    runIds.add(event.runId);
    switch (event.outcome) {
      case 'discovered':
        // A `no-candidate` run marker is not a discovered candidate.
        if (event.candidateKind !== undefined) stats.candidatesDiscovered += 1;
        break;
      case 'proposed':
        stats.candidatesProposed += 1;
        break;
      case 'written':
        stats.candidatesWritten += 1;
        break;
      case 'skipped':
        stats.candidatesSkipped += 1;
        stats.skipReasons[event.reasonCode] = (stats.skipReasons[event.reasonCode] ?? 0) + 1;
        break;
      case 'failed':
        stats.candidatesFailed += 1;
        stats.failureReasons[event.reasonCode] = (stats.failureReasons[event.reasonCode] ?? 0) + 1;
        break;
      case 'unchanged':
        stats.candidatesUnchanged += 1;
        break;
    }
  }
  stats.discoveryRuns = runIds.size;
  return stats;
}

function storageStatistics(
  runtime: Runtime,
  scopeInput: string,
): {
  root: string;
  storageState: MemoryStatusReport['storageState'];
  stats: StorageStatistics | undefined;
} {
  let root = '';
  let storageState: MemoryStatusReport['storageState'] = 'uninitialized';
  let stats: StorageStatistics | undefined;
  try {
    const scope = resolveStorageScope(runtime, scopeInput);
    root = scope.root;
    const layout = detectStorageLayout(scope.root);
    if (layout === 'legacy') storageState = 'unsupported-schema';
    else if (layout === 'occupied') storageState = 'layout-occupied';
    else if (layout === 'managed') {
      storageState = 'managed';
      try {
        const db = openStorageDb(scope.root, { readOnly: true });
        try {
          if (pendingStorageOperations(db).length > 0) {
            storageState = 'recovery-required';
          } else {
            const integrity = db.prepare('PRAGMA integrity_check').get() as {
              integrity_check: string;
            };
            if (integrity.integrity_check !== 'ok') {
              storageState = 'db-corrupt';
            } else {
              stats = dbStatistics(db, runtime.stateRoot, {
                projectId: scope.context.projectId,
                workspaceId: scope.context.workspaceId,
              });
            }
          }
        } finally {
          db.close();
        }
      } catch {
        storageState = 'db-corrupt';
      }
    }
  } catch {
    storageState = 'uninitialized';
  }
  return { root, storageState, stats };
}

export function memoryStatus(runtime: Runtime, scopeInput = '.'): MemoryStatusReport {
  const window = readCaptureEventWindow(runtime.stateRoot);
  const events = window.entries;
  const counted = eventStatistics(events);
  const { root, storageState, stats } = storageStatistics(runtime, scopeInput);
  const lastCaptureAt = events.length > 0 ? (events[events.length - 1]?.at ?? null) : null;
  return {
    version: 2,
    root,
    storageState,
    discoveryRuns: counted.discoveryRuns,
    candidatesDiscovered: counted.candidatesDiscovered,
    candidatesProposed: counted.candidatesProposed,
    candidatesWritten: counted.candidatesWritten,
    candidatesSkipped: counted.candidatesSkipped,
    candidatesFailed: counted.candidatesFailed,
    candidatesUnchanged: counted.candidatesUnchanged,
    skipReasons: counted.skipReasons,
    failureReasons: counted.failureReasons,
    documentsByKind: stats?.documentsByKind ?? {},
    documentsByStatus: stats?.documentsByStatus ?? {},
    documentsByVerification: stats?.documentsByVerification ?? {},
    profileDimensions: stats?.profileDimensions ?? 0,
    profileCapacity: { used: stats?.profileDimensions ?? 0, limit: profileCapacity },
    coreReachable: stats?.coreReachable ?? { reachable: 0, active: 0 },
    unindexedDocuments: stats?.unindexedDocuments ?? 0,
    verificationWindow: stats?.verificationWindow ?? { assessed: 0, total: 0, truncated: false },
    captureWindow: { since: window.since, truncated: window.truncated },
    lastCaptureAt,
    ...(window.reasonCode === undefined ? {} : { diagnosticsReasonCode: window.reasonCode }),
  };
}
