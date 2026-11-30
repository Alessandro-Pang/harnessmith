import { existsSync } from 'node:fs';
import { UnsupportedSchemaError } from '@kyrbis/shared/errors/unsupported-schema';
import { atomicWrite } from '@kyrbis/shared/filesystem/atomic-write';
import { assertSafePath } from '@kyrbis/shared/filesystem/path';
import { readBoundedRegularFile } from '../../../filesystem/bounded-file.js';
import {
  type SyncJournal,
  type SyncJournalStatus,
  type SyncProposal,
  syncJournalPath,
  syncJournalStatuses,
  syncStateRoot,
  validSyncDigest,
} from '../sync-contract.js';
import { triggerSyncTestFault } from '../sync-test-faults.js';

const journalStatusSet = new Set<string>(syncJournalStatuses);

function validJournal(value: unknown): value is SyncJournal {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  if (record.schemaVersion !== 2) {
    throw new UnsupportedSchemaError('Sync journal', record.schemaVersion, 2);
  }
  return (
    validSyncDigest(record.proposalId) &&
    typeof record.bundleId === 'string' &&
    validSyncDigest(record.bundleDigest) &&
    validSyncDigest(record.sourceDigest) &&
    (record.sourceProjectId === null || typeof record.sourceProjectId === 'string') &&
    (record.scope === 'project' || record.scope === 'global') &&
    (record.targetProjectRoot === null || typeof record.targetProjectRoot === 'string') &&
    typeof record.targetMemoryRoot === 'string' &&
    validSyncDigest(record.stagingDigest) &&
    typeof record.expiresOn === 'string' &&
    journalStatusSet.has(String(record.status)) &&
    typeof record.updatedAt === 'string' &&
    Array.isArray(record.appliedKeys) &&
    record.appliedKeys.every((key) => typeof key === 'string') &&
    typeof record.controlsApplied === 'boolean' &&
    Array.isArray(record.conflicts)
  );
}

export function readSyncJournal(stateRoot: string, proposalId: string): SyncJournal | undefined {
  const path = syncJournalPath(stateRoot, proposalId);
  if (!existsSync(path)) return undefined;
  const journal: unknown = JSON.parse(
    readBoundedRegularFile(path, { maxBytes: 256 * 1024, subject: 'Sync journal' }).content,
  );
  if (!validJournal(journal) || journal.proposalId !== proposalId) {
    throw new Error('Sync journal identity is invalid');
  }
  return journal;
}

export function writeSyncJournal(stateRoot: string, journal: SyncJournal): void {
  triggerSyncTestFault('write-sync-journal', { journalStatus: journal.status });
  if (!validJournal(journal)) throw new Error('Invalid sync journal');
  const path = syncJournalPath(stateRoot, journal.proposalId);
  assertSafePath(syncStateRoot(stateRoot), path);
  atomicWrite(path, `${JSON.stringify(journal, null, 2)}\n`, 0o600);
}

export function syncJournalFor(
  proposal: SyncProposal,
  status: SyncJournalStatus,
  appliedKeys: string[] = [],
  controlsApplied = false,
): SyncJournal {
  return {
    schemaVersion: 2,
    proposalId: proposal.proposalId,
    bundleId: proposal.bundleId,
    bundleDigest: proposal.bundleDigest,
    sourceDigest: proposal.sourceDigest,
    sourceProjectId: proposal.sourceProjectId,
    scope: proposal.scope,
    targetProjectRoot: proposal.targetProjectRoot,
    targetMemoryRoot: proposal.targetMemoryRoot,
    stagingDigest: proposal.stagingDigest,
    expiresOn: proposal.expiresOn,
    status,
    updatedAt: new Date().toISOString(),
    appliedKeys,
    controlsApplied,
    conflicts: proposal.conflicts,
  };
}

/** Completed-journal lookup for idempotent replay; identity drift fails closed. */
export function readCompletedSync(
  stateRoot: string,
  proposal: SyncProposal,
  requestedProposalId: string,
): SyncJournal | undefined {
  const journal = readSyncJournal(stateRoot, requestedProposalId);
  if (journal?.status !== 'complete') return undefined;
  const matches =
    journal.bundleId === proposal.bundleId &&
    journal.bundleDigest === proposal.bundleDigest &&
    journal.sourceDigest === proposal.sourceDigest &&
    journal.sourceProjectId === proposal.sourceProjectId &&
    journal.targetProjectRoot === proposal.targetProjectRoot &&
    journal.stagingDigest === proposal.stagingDigest &&
    journal.expiresOn === proposal.expiresOn;
  if (!matches) throw new Error('Sync journal identity does not match the proposal');
  return journal;
}
