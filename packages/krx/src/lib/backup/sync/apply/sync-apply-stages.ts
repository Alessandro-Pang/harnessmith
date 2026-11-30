import type { Runtime } from '../../../../types.js';
import type { SqliteConnection } from '../../../memory/storage/driver/contracts.js';
import type { FaultInjector } from '../../../memory/storage/write/write-validated.js';
import { syncJournalFor, writeSyncJournal } from '../records/sync-journal.js';
import { applyProfile, applyRecord } from '../records/sync-record-write.js';
import type { SyncConflict, SyncProposal, SyncResourceProposal } from '../sync-contract.js';
import { type ControlIngestionResult, ingestDeletionControls } from '../sync-controls.js';
import type { BackupSyncResult } from './sync-apply.js';

export function resultFor(
  proposal: SyncProposal,
  status: BackupSyncResult['status'],
  appliedKeys: string[],
  controls: ControlIngestionResult | null,
): BackupSyncResult {
  return {
    proposalId: proposal.proposalId,
    scope: proposal.scope,
    projectId: proposal.projectId,
    workspaceId: proposal.workspaceId,
    status,
    appliedKeys,
    alreadyPresentKeys: proposal.records
      .filter((record) => record.action === 'already-present')
      .map((record) => record.key),
    localAheadKeys: proposal.records
      .filter((record) => record.action === 'local-ahead')
      .map((record) => record.key),
    adoptedKeys: proposal.records
      .filter((record) => record.action === 'initial-adoption')
      .map((record) => record.key),
    controls,
    conflicts: proposal.conflicts,
  };
}

export function conflictError(conflicts: SyncConflict[]): Error {
  return new Error(
    `Sync has conflicts: ${conflicts
      .map((conflict) => `${conflict.path} (${conflict.reasonCode})`)
      .join(', ')}`,
  );
}

export function ingestControlsStage(
  runtime: Runtime,
  db: SqliteConnection,
  proposal: SyncProposal,
  proposalId: string,
): ControlIngestionResult | null {
  if (!proposal.controls) return null;
  const controls =
    proposal.controls.action === 'ingest'
      ? ingestDeletionControls(db, proposalId, proposal.controls)
      : {
          status: 'already-ingested' as const,
          controlDigest: proposal.controls.controlDigest,
          inserted: 0,
          unchanged: proposal.controls.entries.length,
        };
  writeSyncJournal(runtime.stateRoot, syncJournalFor(proposal, 'controls-applied', [], true));
  return controls;
}

export function commitRecords(
  runtime: Runtime,
  root: string,
  db: SqliteConnection,
  proposal: SyncProposal,
  targets: SyncResourceProposal[],
  staged: Map<string, string>,
  now: string,
  controlsApplied: boolean,
  fault?: FaultInjector,
): void {
  try {
    for (const record of targets) {
      if (record.kind === 'profile') applyProfile(db, record, staged, now);
      else applyRecord(root, db, record, staged, now, fault);
    }
  } catch (error) {
    writeSyncJournal(
      runtime.stateRoot,
      syncJournalFor(proposal, 'validation-failed', [], controlsApplied),
    );
    throw error;
  }
}
