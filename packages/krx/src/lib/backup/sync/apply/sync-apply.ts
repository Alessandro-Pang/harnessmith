import { assertRuntimeCanMutate } from '../../../../runtime.js';
import type { Runtime } from '../../../../types.js';
import type { SqliteConnection } from '../../../memory/storage/driver/contracts.js';
import { withStorageTransaction } from '../../../memory/storage/storage-transaction.js';
import type { FaultInjector } from '../../../memory/storage/write/write-validated.js';
import { type DetailedSyncPlan, planBackupSyncDetailed } from '../plan/sync-plan.js';
import {
  readCompletedSync,
  readSyncJournal,
  syncJournalFor,
  writeSyncJournal,
} from '../records/sync-journal.js';
import { postApplyInvalidation } from '../records/sync-record-write.js';
import type { SyncConflict, SyncProposal } from '../sync-contract.js';
import { type ControlIngestionResult, ingestDeletionControls } from '../sync-controls.js';
import { triggerSyncTestFault } from '../sync-test-faults.js';
import {
  commitRecords,
  conflictError,
  ingestControlsStage,
  resultFor,
} from './sync-apply-stages.js';
import { finalizeSyncApply, recoverFinalization } from './sync-finalize.js';
import { readSyncStagedProposal, readSyncStaging } from './sync-staging.js';

export interface BackupSyncResult {
  proposalId: string;
  scope: 'project' | 'global';
  projectId: string | null;
  workspaceId: string | null;
  status: 'complete' | 'controls-applied-records-blocked';
  appliedKeys: string[];
  alreadyPresentKeys: string[];
  localAheadKeys: string[];
  adoptedKeys: string[];
  controls: ControlIngestionResult | null;
  conflicts: SyncConflict[];
}

type ApplyOutcome = { result: BackupSyncResult; finalizationError?: unknown };

function applyFreshProposal(
  runtime: Runtime,
  root: string,
  db: SqliteConnection,
  proposal: SyncProposal,
  proposalId: string,
  now: string,
  fault?: FaultInjector,
): ApplyOutcome {
  if (proposal.conflicts.length > 0) {
    // Independent deletion-control ingestion may still proceed and report an
    // explicit controls-applied/records-blocked partial result; rejected
    // records never advance a base.
    if (proposal.controls && proposal.controls.action === 'ingest') {
      const controls = ingestDeletionControls(db, proposalId, proposal.controls);
      writeSyncJournal(runtime.stateRoot, syncJournalFor(proposal, 'controls-applied', [], true));
      return { result: resultFor(proposal, 'controls-applied-records-blocked', [], controls) };
    }
    writeSyncJournal(runtime.stateRoot, syncJournalFor(proposal, 'conflict'));
    throw conflictError(proposal.conflicts);
  }
  let staged: Map<string, string>;
  try {
    staged = readSyncStaging(runtime.stateRoot, proposal);
  } catch (error) {
    writeSyncJournal(runtime.stateRoot, syncJournalFor(proposal, 'validation-failed'));
    throw error;
  }
  const controls = ingestControlsStage(runtime, db, proposal, proposalId);
  const targets = proposal.records.filter(
    (record) => record.action === 'initial-adoption' || record.action === 'update-fast-forward',
  );
  commitRecords(runtime, root, db, proposal, targets, staged, now, controls !== null, fault);
  const appliedRecords = proposal.records.filter(
    (record) =>
      record.action === 'initial-adoption' ||
      record.action === 'update-fast-forward' ||
      record.action === 'already-present',
  );
  const appliedKeys = appliedRecords.map((record) => record.key);
  writeSyncJournal(
    runtime.stateRoot,
    syncJournalFor(proposal, 'records-committed', appliedKeys, controls !== null),
  );
  triggerSyncTestFault('after-records-committed');
  const finalization = finalizeSyncApply(runtime, proposal, appliedRecords);
  if (finalization.error !== undefined) {
    return {
      result: resultFor(proposal, 'complete', appliedKeys, controls),
      finalizationError: finalization.error,
    };
  }
  return { result: resultFor(proposal, 'complete', appliedKeys, controls) };
}

function resumeDriftedProposal(
  runtime: Runtime,
  plan: DetailedSyncPlan,
  proposalId: string,
): ApplyOutcome {
  const { proposal } = plan;
  const requestedJournal = readSyncJournal(runtime.stateRoot, proposalId);
  const completed = readCompletedSync(runtime.stateRoot, proposal, proposalId);
  if (
    completed &&
    proposal.conflicts.length === 0 &&
    proposal.records.every(
      (record) => record.action === 'already-present' || record.action === 'local-ahead',
    )
  ) {
    // Every replay verifies/redoes the required idempotent invalidation stage;
    // a rebuilt cache or re-verified record never survives a completed replay.
    postApplyInvalidation(
      runtime,
      proposal,
      proposal.records.filter((record) => completed.appliedKeys.includes(record.key)),
    );
    return { result: resultFor(proposal, 'complete', completed.appliedKeys, null) };
  }
  if (requestedJournal?.status === 'records-committed') {
    const recovered = recoverFinalization(runtime, plan, proposalId);
    if (recovered) {
      return {
        result: resultFor(recovered.proposal, 'complete', recovered.appliedKeys, null),
        ...(recovered.finalizationError !== undefined
          ? { finalizationError: recovered.finalizationError }
          : {}),
      };
    }
  }
  if (requestedJournal?.status === 'controls-applied') {
    const stagedProposal = readSyncStagedProposal(runtime.stateRoot, proposalId);
    if (
      stagedProposal.bundleDigest === proposal.bundleDigest &&
      stagedProposal.sourceDigest === proposal.sourceDigest &&
      stagedProposal.targetMemoryRoot === proposal.targetMemoryRoot
    ) {
      return {
        result: resultFor(proposal, 'controls-applied-records-blocked', [], {
          status: 'already-ingested',
          controlDigest: stagedProposal.controls?.controlDigest ?? '',
          inserted: 0,
          unchanged: stagedProposal.controls?.entries.length ?? 0,
        }),
      };
    }
  }
  if (requestedJournal?.status === 'conflict') {
    throw conflictError(requestedJournal.conflicts);
  }
  throw new Error('Sync proposal is stale, changed, or no longer applicable');
}

function applyWithinLock(
  runtime: Runtime,
  bundleRoot: string,
  projectRoot: string | undefined,
  proposalId: string,
  root: string,
  db: SqliteConnection,
  now: string,
  fault?: FaultInjector,
): ApplyOutcome {
  const plan = planBackupSyncDetailed({
    runtime,
    bundleRoot,
    ...(projectRoot ? { projectRoot } : {}),
  });
  const { proposal } = plan;
  if (proposal.targetMemoryRoot !== root) {
    throw new Error('Sync target root does not match the owning storage transaction');
  }
  if (proposal.proposalId === proposalId) {
    return applyFreshProposal(runtime, root, db, proposal, proposalId, now, fault);
  }
  return resumeDriftedProposal(runtime, plan, proposalId);
}

/**
 * Proposal-bound schema 2 apply: recompute every identity inside the Memory
 * owning lock, ingest deletion controls as an independent idempotent stage,
 * commit records through writeValidated, then finalise the applied base.
 * Crash replay only verifies committed digests and finalises; it never
 * rewrites bodies. Postcommit failures stay retryable with the same proposal.
 */
function applyBackupSync({
  runtime,
  bundleRoot,
  projectRoot,
  proposalId,
  fault,
}: {
  runtime: Runtime;
  bundleRoot: string;
  projectRoot?: string;
  proposalId: string;
  fault?: FaultInjector;
}): BackupSyncResult {
  assertRuntimeCanMutate(runtime);
  const outcome = withStorageTransaction(runtime, projectRoot ?? 'global', ({ root, db, now }) =>
    applyWithinLock(runtime, bundleRoot, projectRoot, proposalId, root, db, now, fault),
  );
  if (outcome.finalizationError !== undefined) {
    throw new Error(
      `Sync content was applied, but finalization failed: ${String(outcome.finalizationError)}; retry the same proposal to complete finalization`,
      {
        cause: outcome.finalizationError instanceof Error ? outcome.finalizationError : undefined,
      },
    );
  }
  return outcome.result;
}

export function applyProjectBackupSync(options: {
  runtime: Runtime;
  bundleRoot: string;
  projectRoot: string;
  proposalId: string;
  fault?: FaultInjector;
}): BackupSyncResult {
  return applyBackupSync(options);
}

export function applyGlobalBackupSync(options: {
  runtime: Runtime;
  bundleRoot: string;
  proposalId: string;
  fault?: FaultInjector;
}): BackupSyncResult {
  return applyBackupSync(options);
}
