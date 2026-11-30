import type { SyncJournalStatus } from './sync-contract.js';

/**
 * Test-only fault injection for sync finalization. Production code never arms
 * faults; arming outside a test environment throws. Trigger points are no-ops
 * unless a test armed a matching fault, so production behavior is unchanged.
 *
 * Kept inside the sync subdomain (rather than a test helper with explicit
 * finalize hooks) because the trigger points span low-level journal writers
 * (`writeSyncJournal`, `writeSyncBase`), finalize/apply, and restore completion;
 * threading optional hooks through those signatures would touch journal and
 * restore semantics. The restore subdomain imports only this seam from sync.
 */
export type SyncFaultPoint =
  | 'write-sync-base'
  | 'ensure-project-binding'
  | 'write-sync-journal'
  | 'verify-sync-targets'
  | 'write-restore-completion'
  | 'control-ingestion'
  | 'after-control-ingestion'
  | 'after-records-committed'
  | 'before-base-committed'
  | 'post-apply-invalidation'
  | 'forget-target-deleted'
  | 'forget-target-committed'
  | 'staging-resources-written';

export interface SyncFaultOptions {
  /** How many matching calls fail before the fault disarms. Defaults to 1. */
  times?: number;
  /** Matching calls to let pass before the first failure. Defaults to 0. */
  skip?: number;
  /** Only fail write-sync-journal calls with this status. */
  journalStatus?: SyncJournalStatus;
  message?: string;
}

interface ArmedFault {
  remaining: number;
  skip: number;
  journalStatus?: SyncJournalStatus | undefined;
  message: string;
}

const faults = new Map<SyncFaultPoint, ArmedFault>();
const barriers = new Map<SyncFaultPoint, () => void>();

function assertTestEnvironment(): void {
  if (process.env.VITEST !== 'true' && process.env.NODE_ENV !== 'test') {
    throw new Error('Sync fault injection hooks are test-only');
  }
}

/**
 * Test-only barrier: runs a real callback at a trigger point so interleaving
 * tests can perform a genuine concurrent operation mid read-modify-write.
 * Production code never arms barriers.
 */
export function armSyncTestBarrier(point: SyncFaultPoint, callback: () => void): void {
  assertTestEnvironment();
  barriers.set(point, callback);
}

export function armSyncTestFault(point: SyncFaultPoint, options: SyncFaultOptions = {}): void {
  assertTestEnvironment();
  faults.set(point, {
    remaining: options.times ?? 1,
    skip: options.skip ?? 0,
    journalStatus: options.journalStatus,
    message: options.message ?? `Injected sync fault: ${point}`,
  });
}

export function clearSyncTestFaults(): void {
  faults.clear();
  barriers.clear();
}

export function triggerSyncTestFault(
  point: SyncFaultPoint,
  context: { journalStatus?: SyncJournalStatus } = {},
): void {
  const barrier = barriers.get(point);
  if (barrier) barrier();
  const fault = faults.get(point);
  if (!fault) return;
  if (fault.journalStatus !== undefined && fault.journalStatus !== context.journalStatus) return;
  if (fault.skip > 0) {
    fault.skip -= 1;
    return;
  }
  fault.remaining -= 1;
  if (fault.remaining <= 0) faults.delete(point);
  throw new Error(fault.message);
}
