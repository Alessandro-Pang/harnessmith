import { coreUnreachableDocuments } from '../storage/core-projection.js';
import type { SqliteConnection } from '../storage/driver/contracts.js';
import type { MemoryNamespace } from '../storage/memory-identity.js';
import { boundedAll, storageQueryRowLimit } from '../storage/storage-db.js';
import type { DocumentRow } from '../storage/storage-rows.js';
import type { VerificationIdentity } from '../verification/source-verification.js';
import { effectiveVerificationState } from '../verification/verification-state.js';
import type { CaptureEvent } from './capture-events.js';

/** Bounded DB totals and device-event aggregation shared by `memory status`. */
function countBy(rows: Array<{ key: string; total: number }>): Record<string, number> {
  return Object.fromEntries(rows.map((row) => [row.key, row.total]));
}

export function dbStatistics(
  db: SqliteConnection,
  stateRoot: string,
  identity: VerificationIdentity,
): {
  documentsByKind: Record<string, number>;
  documentsByStatus: Record<string, number>;
  documentsByVerification: Record<string, number>;
  profileDimensions: number;
  coreReachable: { reachable: number; active: number };
  unindexedDocuments: number;
} {
  const documentsByKind = countBy(
    db
      .prepare('SELECT kind AS key, COUNT(*) AS total FROM memory_documents GROUP BY kind LIMIT 64')
      .all() as Array<{ key: string; total: number }>,
  );
  const documentsByStatus = countBy(
    db
      .prepare(
        'SELECT status AS key, COUNT(*) AS total FROM memory_documents GROUP BY status LIMIT 64',
      )
      .all() as Array<{ key: string; total: number }>,
  );
  const active = (
    db.prepare("SELECT COUNT(*) AS total FROM memory_documents WHERE status = 'active'").get() as {
      total: number;
    }
  ).total;
  const unreachable = coreUnreachableDocuments(db).length;
  const profileDimensions = (
    db.prepare('SELECT COUNT(*) AS total FROM profile_entries').get() as { total: number }
  ).total;
  // Real device-local verification annotation (WP4): cheap, no external source
  // reads. Bounded by the same row budget as every other storage read.
  const documentsByVerification: Record<string, number> = {};
  const rows = boundedAll<DocumentRow>(
    db,
    'SELECT * FROM memory_documents ORDER BY memory_id LIMIT ?',
    [storageQueryRowLimit],
    storageQueryRowLimit,
  );
  for (const row of rows) {
    const { state } = effectiveVerificationState(
      stateRoot,
      row.namespace as MemoryNamespace,
      row,
      identity,
    );
    documentsByVerification[state] = (documentsByVerification[state] ?? 0) + 1;
  }
  return {
    documentsByKind,
    documentsByStatus,
    documentsByVerification,
    profileDimensions,
    coreReachable: { reachable: Math.max(0, active - unreachable), active },
    unindexedDocuments: unreachable,
  };
}

export interface EventStatistics {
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

export function eventStatistics(events: readonly CaptureEvent[]): EventStatistics {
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
        stats.candidatesDiscovered += 1;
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

/**
 * Isolate the device event window to one scope. A bound project matches the
 * projectId the capture ran under; global/shared match the candidate namespace.
 * Legacy events without projectId/namespace never match a specific scope, so
 * they only surface in the device aggregate. An unbound/conflict project has no
 * identity to isolate by and falls back to the device window.
 */
export function scopeEvents(
  events: readonly CaptureEvent[],
  scope: { kind: 'global' | 'shared' | 'project'; projectId: string | null; resolution: string },
): readonly CaptureEvent[] {
  if (scope.kind === 'project') {
    if (scope.resolution !== 'bound' || !scope.projectId) return events;
    const projectId = scope.projectId;
    return events.filter((event) => event.projectId === projectId);
  }
  const namespace = scope.kind === 'shared' ? 'shared' : 'global';
  return events.filter((event) => event.namespace === namespace);
}
