import type { Runtime } from '../../../types.js';
import { profileCapacity } from '../profile/profile-store.js';
import { type MemoryScopeOptions, parseMemoryScope } from '../project/memory-scope.js';
import { resolveProjectMemoryContext } from '../project/project-memory-context.js';
import { projectNamespace } from '../storage/memory-identity.js';
import { type StorageBodyConsistency, storageBodyConsistency } from '../storage/storage-body.js';
import { openStorageDb } from '../storage/storage-db.js';
import { detectStorageLayout } from '../storage/storage-layout.js';
import { pendingStorageOperations } from '../storage/write/write-validated.js';
import type { VerificationIdentity } from '../verification/source-verification.js';
import { type CaptureEvent, readCaptureEventWindow } from './capture-events.js';
import { dbStatistics } from './capture-status-db.js';
import {
  buildStatusDiagnostics,
  type MemoryStatusDiagnostic,
} from './capture-status-diagnostics.js';
import { type EventStatistics, eventStatistics, scopeEvents } from './capture-status-statistics.js';

/**
 * Read-only `memory status --json`. Event statistics come from the device
 * stream and stay queryable when the DB is corrupt, uninitialized, occupied or
 * recovery-pending. Document/profile/Core totals come from the canonical tables
 * when readable. The report never masks a scope error as an empty uninitialized
 * root: it carries the resolved `scope`, a `valid` flag and `diagnostics`, and
 * isolates capture counters by scope (legacy unscoped events only count toward
 * the device aggregate).
 */
interface MemoryStatusScope {
  kind: 'global' | 'shared' | 'project';
  input: string;
  rootKind: 'global' | 'project';
  projectId: string | null;
  namespace: string | null;
  resolution: 'bound' | 'unbound' | 'conflict' | 'global';
}

export interface MemoryStatusReport {
  version: 2;
  root: string;
  scope: MemoryStatusScope;
  valid: boolean;
  diagnostics: MemoryStatusDiagnostic[];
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
  /** Device-wide aggregate over the whole retained window, including legacy unscoped events. */
  device: EventStatistics;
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
  /**
   * DB↔body consistency coverage for the resolved root; null when the storage
   * is not a readable managed layout. `complete:false` means the row budget
   * stopped the check early and the store must not be reported as healthy.
   */
  bodyConsistency: { examined: number; total: number; complete: boolean } | null;
  diagnosticsReasonCode?: 'capture-diagnostics-unavailable';
}

/**
 * Event aggregation with the upstream no-candidate correction: a `discovered`
 * run marker without a candidateKind is not a discovered candidate, while the
 * run itself still counts toward discoveryRuns.
 */
function countEventStatistics(events: readonly CaptureEvent[]): EventStatistics {
  const stats = eventStatistics(events);
  const markers = events.filter(
    (event) => event.outcome === 'discovered' && event.candidateKind === undefined,
  ).length;
  stats.candidatesDiscovered -= markers;
  return stats;
}

function storageStatistics(
  runtime: Runtime,
  root: string,
  readable: boolean,
  identity: VerificationIdentity,
): {
  storageState: MemoryStatusReport['storageState'];
  stats: ReturnType<typeof dbStatistics> | undefined;
  body: StorageBodyConsistency | null;
} {
  const layout = detectStorageLayout(root);
  if (layout === 'legacy')
    return { storageState: 'unsupported-schema', stats: undefined, body: null };
  if (layout === 'occupied')
    return { storageState: 'layout-occupied', stats: undefined, body: null };
  if (layout !== 'managed' || !readable) {
    return { storageState: 'uninitialized', stats: undefined, body: null };
  }
  try {
    const db = openStorageDb(root, { readOnly: true });
    try {
      if (pendingStorageOperations(db).length > 0) {
        return { storageState: 'recovery-required', stats: undefined, body: null };
      }
      const integrity = db.prepare('PRAGMA integrity_check').get() as { integrity_check: string };
      if (integrity.integrity_check !== 'ok') {
        return { storageState: 'db-corrupt', stats: undefined, body: null };
      }
      const stats = dbStatistics(db, runtime.stateRoot, identity);
      // A managed layout is not automatically healthy: share the DB↔body
      // consistency check with bootstrap and `memory check`. The check must
      // cover the whole store; an exhausted budget is disclosed, not masked.
      const body = storageBodyConsistency(db, root);
      return { storageState: 'managed', stats, body };
    } finally {
      db.close();
    }
  } catch {
    return { storageState: 'db-corrupt', stats: undefined, body: null };
  }
}

export function memoryStatus(
  runtime: Runtime,
  scopeInput?: string,
  options: MemoryScopeOptions = {},
): MemoryStatusReport {
  // Invalid scope input fails closed as CLI_USAGE instead of a fake empty report.
  const parsed = parseMemoryScope(scopeInput, options, 'krx memory status');
  const context =
    parsed.kind === 'project'
      ? resolveProjectMemoryContext(runtime, parsed.path)
      : resolveProjectMemoryContext(runtime, 'global');
  const root = context.memoryRoot;
  const projectId = parsed.kind === 'project' ? context.projectId : null;
  const resolution = parsed.kind === 'project' ? context.resolution : 'global';
  const readable = parsed.kind !== 'project' || (resolution === 'bound' && Boolean(projectId));
  const namespace =
    parsed.kind === 'shared'
      ? 'global:shared'
      : parsed.kind === 'global'
        ? 'global'
        : projectId
          ? projectNamespace(projectId)
          : null;
  const scope: MemoryStatusScope = {
    kind: parsed.kind,
    input: scopeInput ?? '.',
    rootKind: parsed.kind === 'project' ? 'project' : 'global',
    projectId,
    namespace,
    resolution,
  };

  const window = readCaptureEventWindow(runtime.stateRoot);
  const { storageState, stats, body } = storageStatistics(runtime, root, readable, {
    projectId: context.projectId,
    workspaceId: context.workspaceId,
  });
  const bodyIssueCount = body?.issues.length ?? 0;
  // Managed is not healthy unless every document was examined and consistent;
  // an exhausted consistency budget fails closed instead of faking health.
  const valid =
    storageState === 'managed' && body !== null && bodyIssueCount === 0 && body.complete;
  const diagnostics = buildStatusDiagnostics({
    kind: parsed.kind,
    projectPath: parsed.kind === 'project' ? parsed.path : null,
    resolution,
    storageState,
    bodyIssueCount,
    body,
  });

  const scoped = scopeEvents(window.entries, { kind: parsed.kind, projectId, resolution });
  const counted = countEventStatistics(scoped);
  const device = countEventStatistics(window.entries);
  const lastCaptureAt = scoped.length > 0 ? (scoped[scoped.length - 1]?.at ?? null) : null;
  return {
    version: 2,
    root,
    scope,
    valid,
    diagnostics,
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
    device,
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
    bodyConsistency:
      body === null
        ? null
        : { examined: body.examined, total: body.total, complete: body.complete },
    ...(window.reasonCode === undefined ? {} : { diagnosticsReasonCode: window.reasonCode }),
  };
}
