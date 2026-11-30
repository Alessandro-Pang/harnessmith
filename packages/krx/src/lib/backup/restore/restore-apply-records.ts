import type { Runtime } from '../../../types.js';
import type { SqliteConnection } from '../../memory/storage/driver/contracts.js';
import { baseEntryForRecord } from '../sync/apply/sync-finalize.js';
import {
  applyProfile,
  applyRecord,
  postApplyInvalidation,
} from '../sync/records/sync-record-write.js';
import { mutateSyncBase, withAppliedBase } from '../sync/sync-base.js';
import type { SyncBaseEntry, SyncResourceProposal } from '../sync/sync-contract.js';
import { ingestDeletionControls, readDeletionControl } from '../sync/sync-controls.js';
import { triggerSyncTestFault } from '../sync/sync-test-faults.js';
import { assertRecordsCommitted } from '../sync/sync-verify.js';
import type { BackupRestoreResult } from './backup-restore.js';
import {
  readCompletedRestore,
  writeCompletedRestore,
  writePendingRestore,
  writeRecordsCommittedRestore,
} from './restore-journal.js';
import type {
  BackupRestoreProposal,
  DetailedRestorePlan,
  RestoreRecordProposal,
} from './restore-plan.js';
import {
  planGlobalBackupRestoreDetailed,
  planProjectBackupRestoreDetailed,
} from './restore-plan.js';

function syncRecordFor(record: RestoreRecordProposal): SyncResourceProposal {
  return {
    key: record.key,
    kind: record.kind,
    memoryId: record.memoryId,
    profileKey: record.profileKey,
    namespace: record.namespace,
    typedIdentity: record.typedIdentity,
    resourcePath: record.resourcePath,
    bodyPath: record.bodyPath,
    resourceSha256: record.resourceSha256,
    bodySha256: record.bodySha256,
    remoteDigest: record.remoteDigest,
    parentDigest: record.parentDigest,
    baseDigests: [],
    localDigest: record.localDigest,
    action:
      record.action === 'create'
        ? 'initial-adoption'
        : record.action === 'already-present'
          ? 'already-present'
          : 'conflict',
  };
}

/**
 * Per-identity anti-revival guard immediately before apply: even if a tombstone
 * was ingested after planning (e.g. by this bundle's own controls), a deleted
 * identity must never be re-created. Keyed read, bounded by the bundle size.
 */
function assertNotTombstoned(db: SqliteConnection, record: SyncResourceProposal): void {
  const control =
    record.kind === 'profile'
      ? record.profileKey
        ? readDeletionControl(db, 'global', record.profileKey)
        : undefined
      : record.namespace && record.memoryId
        ? readDeletionControl(db, record.namespace, record.memoryId)
        : undefined;
  if (control) {
    throw new Error(
      `Restore cannot resurrect a tombstoned identity (deletion-conflict): ${record.key}`,
    );
  }
}

function assertNoRestoreConflicts(proposal: BackupRestoreProposal): void {
  if (proposal.conflicts.length > 0) {
    throw new Error(
      `Restore has conflicts: ${proposal.conflicts
        .map((conflict) => `${conflict.path} (${conflict.reasonCode})`)
        .join(', ')}`,
    );
  }
}

function finalizeRestoreBase(
  runtime: Runtime,
  proposal: BackupRestoreProposal,
  appliedRecords: readonly SyncResourceProposal[],
): void {
  mutateSyncBase(
    runtime.stateRoot,
    proposal.scope,
    proposal.sourceProjectId ?? undefined,
    (base) => {
      const entries: Record<string, SyncBaseEntry> = { ...base?.applied?.entries };
      for (const record of appliedRecords) {
        entries[record.key] = baseEntryForRecord(record);
      }
      const sorted: Record<string, SyncBaseEntry> = {};
      for (const key of Object.keys(entries).sort()) {
        const entry = entries[key];
        if (entry) sorted[key] = entry;
      }
      return withAppliedBase(
        base,
        proposal.scope,
        proposal.targetProjectRoot,
        proposal.sourceProjectId,
        {
          bundleId: proposal.bundleId,
          sourceDigest: proposal.sourceDigest,
          bundleDigest: proposal.bundleDigest,
          appliedAt: new Date().toISOString(),
          entries: sorted,
        },
      );
    },
  );
}

function finalizeRecordRestore(
  runtime: Runtime,
  proposal: BackupRestoreProposal,
  appliedRecords: SyncResourceProposal[],
): void {
  triggerSyncTestFault('write-restore-completion');
  finalizeRestoreBase(runtime, proposal, appliedRecords);
  postApplyInvalidation(
    runtime,
    { scope: proposal.scope, projectId: proposal.sourceProjectId },
    appliedRecords,
  );
  writeCompletedRestore(runtime.stateRoot, proposal);
}

function applyFreshRecordRestore(
  runtime: Runtime,
  root: string,
  db: SqliteConnection,
  proposal: BackupRestoreProposal,
  proposalId: string,
  staged: Map<string, string>,
  now: string,
): void {
  assertNoRestoreConflicts(proposal);
  writePendingRestore(runtime.stateRoot, proposal);
  let controlsApplied = false;
  if (proposal.controls && proposal.controls.action === 'ingest') {
    ingestDeletionControls(db, proposalId, proposal.controls);
    controlsApplied = true;
  }
  const targets = proposal.records
    .filter((record) => record.action === 'create')
    .map(syncRecordFor);
  for (const record of targets) {
    assertNotTombstoned(db, record);
    if (record.kind === 'profile') applyProfile(db, record, staged, now);
    else applyRecord(root, db, record, staged, now);
  }
  const appliedRecords = proposal.records
    .filter((record) => record.action === 'create' || record.action === 'already-present')
    .map(syncRecordFor);
  writeRecordsCommittedRestore(
    runtime.stateRoot,
    proposal,
    appliedRecords.map((record) => record.key),
    controlsApplied,
  );
  finalizeRecordRestore(runtime, proposal, appliedRecords);
}

export interface RecordRestoreOutcome {
  plan: DetailedRestorePlan;
  bindingProjectId: string | null;
  workspaceId: string | null;
}

export function applyRecordRestoreWithinLock(
  runtime: Runtime,
  bundleRoot: string,
  projectRoot: string | undefined,
  proposalId: string,
  root: string,
  db: SqliteConnection,
  now: string,
): RecordRestoreOutcome {
  const plan = projectRoot
    ? planProjectBackupRestoreDetailed({ runtime, bundleRoot, projectRoot })
    : planGlobalBackupRestoreDetailed({ runtime, bundleRoot });
  const { proposal } = plan;
  if (proposal.targetMemoryRoot !== root) {
    throw new Error('Restore target root does not match the owning storage transaction');
  }
  const done = { plan, bindingProjectId: proposal.sourceProjectId, workspaceId: null };
  if (proposal.proposalId === proposalId) {
    const staged = new Map(plan.staged.map((resource) => [resource.path, resource.content]));
    applyFreshRecordRestore(runtime, root, db, proposal, proposalId, staged, now);
    return done;
  }
  // Drifted replan: only an exactly matching durable journal may resume.
  const journal = readCompletedRestore(runtime.stateRoot, proposal, proposalId);
  if (!journal) {
    throw new Error('Restore proposal is stale, changed, or no longer applicable');
  }
  assertNoRestoreConflicts(proposal);
  if (journal.phase === 'complete') {
    if (!proposal.records.every((record) => record.action === 'already-present')) {
      throw new Error('Restore proposal is stale, changed, or no longer applicable');
    }
    return done;
  }
  if (journal.phase === 'records-committed') {
    // Replay only verifies committed digests and finalises; never rewrites bodies.
    const committed = proposal.records
      .filter((record) => journal.appliedKeys.includes(record.key))
      .map(syncRecordFor);
    assertRecordsCommitted(db, root, committed);
    finalizeRecordRestore(runtime, proposal, committed);
    return done;
  }
  throw new Error('Restore proposal is stale, changed, or no longer applicable');
}

export function recordRestoreResult(
  proposalId: string,
  plan: DetailedRestorePlan,
  binding: { projectId: string | null; workspaceId: string | null },
): BackupRestoreResult {
  return {
    proposalId,
    projectId: binding.projectId,
    workspaceId: binding.workspaceId,
    importedPaths: plan.proposal.records
      .filter((record) => record.action === 'create')
      .map((record) => record.resourcePath),
    alreadyPresentPaths: plan.proposal.records
      .filter((record) => record.action === 'already-present')
      .map((record) => record.resourcePath),
    taskIds: [],
    appliedKeys: plan.proposal.records
      .filter((record) => record.action === 'create' || record.action === 'already-present')
      .map((record) => record.key),
    status: 'complete',
  };
}
