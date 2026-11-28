import { existsSync } from 'node:fs';
import { atomicWrite } from '@harnessmith/shared/filesystem/atomic-write';
import { assertSafePath } from '@harnessmith/shared/filesystem/path';
import { readBoundedRegularFile } from '../../filesystem/bounded-file.js';
import {
  type SyncBase,
  type SyncBaseEntry,
  type SyncJournal,
  type SyncJournalStatus,
  type SyncProposal,
  syncBasePath,
  syncJournalPath,
  syncJournalStatuses,
  syncStateRoot,
  validSyncDigest,
} from './sync-contract.js';
import { triggerSyncTestFault } from './sync-test-faults.js';

const journalStatusSet = new Set<string>(syncJournalStatuses);

function validIdentity(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    (record.kind === 'finding' || record.kind === 'experience') && validSyncDigest(record.digest)
  );
}

function validJournal(value: unknown): value is SyncJournal {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    record.schemaVersion === 1 &&
    validSyncDigest(record.proposalId) &&
    typeof record.bundleId === 'string' &&
    validSyncDigest(record.bundleDigest) &&
    validSyncDigest(record.sourceDigest) &&
    typeof record.sourceProjectId === 'string' &&
    typeof record.targetProjectRoot === 'string' &&
    typeof record.targetMemoryRoot === 'string' &&
    validSyncDigest(record.stagingDigest) &&
    typeof record.expiresOn === 'string' &&
    journalStatusSet.has(String(record.status)) &&
    typeof record.updatedAt === 'string' &&
    Array.isArray(record.appliedPaths) &&
    record.appliedPaths.every((path) => typeof path === 'string') &&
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
  appliedPaths: string[] = [],
): SyncJournal {
  return {
    schemaVersion: 1,
    proposalId: proposal.proposalId,
    bundleId: proposal.bundleId,
    bundleDigest: proposal.bundleDigest,
    sourceDigest: proposal.sourceDigest,
    sourceProjectId: proposal.sourceProjectId,
    targetProjectRoot: proposal.targetProjectRoot,
    targetMemoryRoot: proposal.targetMemoryRoot,
    stagingDigest: proposal.stagingDigest,
    expiresOn: proposal.expiresOn,
    status,
    updatedAt: new Date().toISOString(),
    appliedPaths,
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

function validBaseEntry(value: unknown): value is SyncBaseEntry {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return validSyncDigest(record.sha256) && validIdentity(record.identity);
}

function validBase(value: unknown): value is SyncBase {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  if (
    record.schemaVersion !== 1 ||
    typeof record.projectRoot !== 'string' ||
    (record.projectId !== null && typeof record.projectId !== 'string') ||
    (record.lastBundleDigest !== null && !validSyncDigest(record.lastBundleDigest)) ||
    typeof record.updatedAt !== 'string' ||
    typeof record.entries !== 'object' ||
    record.entries === null
  ) {
    return false;
  }
  return Object.values(record.entries).every(validBaseEntry);
}

export function readSyncBase(stateRoot: string, projectRoot: string): SyncBase | undefined {
  const path = syncBasePath(stateRoot, projectRoot);
  if (!existsSync(path)) return undefined;
  const base: unknown = JSON.parse(
    readBoundedRegularFile(path, { maxBytes: 4 * 1024 * 1024, subject: 'Sync base journal' })
      .content,
  );
  if (!validBase(base)) throw new Error('Invalid sync base journal');
  return base;
}

export function writeSyncBase(stateRoot: string, base: SyncBase): void {
  triggerSyncTestFault('write-sync-base');
  if (!validBase(base)) throw new Error('Invalid sync base journal');
  const path = syncBasePath(stateRoot, base.projectRoot);
  assertSafePath(syncStateRoot(stateRoot), path);
  atomicWrite(path, `${JSON.stringify(base, null, 2)}\n`, 0o600);
}

/**
 * Next per-project base after a successful apply. Deletions never propagate:
 * local-ahead and remote-deleted entries keep their previous base identity.
 */
export function nextSyncBase(existing: SyncBase | undefined, proposal: SyncProposal): SyncBase {
  const entries: Record<string, SyncBaseEntry> = { ...existing?.entries };
  for (const resource of proposal.resources) {
    if (resource.sourceDigest === null || resource.identity === null) continue;
    if (
      resource.action === 'create' ||
      resource.action === 'update-fast-forward' ||
      resource.action === 'already-present'
    ) {
      entries[resource.path] = { sha256: resource.sourceDigest, identity: resource.identity };
    }
  }
  const sorted: Record<string, SyncBaseEntry> = {};
  for (const path of Object.keys(entries).sort()) {
    const entry = entries[path];
    if (entry) sorted[path] = entry;
  }
  return {
    schemaVersion: 1,
    projectRoot: proposal.targetProjectRoot,
    projectId: proposal.projectId ?? existing?.projectId ?? null,
    lastBundleDigest: proposal.bundleDigest,
    entries: sorted,
    updatedAt: new Date().toISOString(),
  };
}
