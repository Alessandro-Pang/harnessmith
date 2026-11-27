import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { readBoundedRegularFile } from '../filesystem/bounded-file.js';
import { atomicWrite } from '../filesystem/files.js';
import { assertSafePath } from '../filesystem/safe-path.js';
import { withMemoryLock } from '../memory/memory-lock.js';
import { backupRegistryRoot } from '../memory/project-registry-files.js';
import type { BackupRestoreProposal } from './restore-plan.js';

/**
 * Durable restore journal. `phase` is additive: legacy journals without it are
 * completed restores. A `pending` journal is written before content apply so a
 * binding/journal finalization failure stays retryable with the same proposal;
 * it never authorizes applying a different bundle or target.
 */
interface RestoreJournal {
  schemaVersion: 1;
  proposalId: string;
  bundleId: string;
  bundleDigest: string;
  sourceDigest: string;
  sourceProjectId: string;
  targetProjectRoot: string;
  targetMemoryRoot?: string;
  expiresOn: string;
  taskIds: string[];
  phase?: 'pending' | 'complete';
  startedAt?: string;
  completedAt?: string;
}

function validDigest(value: unknown): value is string {
  return typeof value === 'string' && /^sha256:[a-f0-9]{64}$/.test(value);
}

function taskIdsForProposal(proposal: BackupRestoreProposal): string[] {
  return [
    ...new Set(
      proposal.resources
        .map((resource) => resource.targetTaskId)
        .filter((taskId): taskId is string => Boolean(taskId)),
    ),
  ].sort();
}

function journalPath(stateRoot: string, proposalId: string): string {
  if (!validDigest(proposalId)) throw new Error('Invalid restore proposal ID');
  return join(
    backupRegistryRoot(stateRoot),
    'restores',
    `${createHash('sha256').update(proposalId).digest('hex')}.json`,
  );
}

function journalPhase(journal: RestoreJournal): 'pending' | 'complete' {
  if (journal.phase === undefined) return 'complete';
  if (journal.phase !== 'pending' && journal.phase !== 'complete') {
    throw new Error('Invalid restore journal phase');
  }
  return journal.phase;
}

function assertJournalTimestamps(journal: RestoreJournal): void {
  const phase = journalPhase(journal);
  if (phase === 'complete' && typeof journal.completedAt !== 'string') {
    throw new Error('Invalid restore journal completion time');
  }
  if (phase === 'pending' && typeof journal.startedAt !== 'string') {
    throw new Error('Invalid restore journal start time');
  }
}

function journalTargetMatches(journal: RestoreJournal, proposal: BackupRestoreProposal): boolean {
  return (
    journal.targetMemoryRoot === undefined || journal.targetMemoryRoot === proposal.targetMemoryRoot
  );
}

function readJournalFile(path: string): RestoreJournal {
  return JSON.parse(
    readBoundedRegularFile(path, { maxBytes: 64 * 1024, subject: 'Restore journal' }).content,
  ) as RestoreJournal;
}

/**
 * Reads the journal recorded for `requestedProposalId` and verifies it still
 * describes exactly this bundle and target. Both pending and completed
 * journals are returned; any identity or task-ID drift throws instead of
 * silently extending the old apply permission.
 */
export function readCompletedRestore(
  stateRoot: string,
  proposal: BackupRestoreProposal,
  requestedProposalId = proposal.proposalId,
): RestoreJournal | undefined {
  const path = journalPath(stateRoot, requestedProposalId);
  if (!existsSync(path)) return undefined;
  const journal = readJournalFile(path);
  const matches =
    journal.schemaVersion === 1 &&
    journal.proposalId === requestedProposalId &&
    journal.bundleId === proposal.bundleId &&
    journal.bundleDigest === proposal.bundleDigest &&
    journal.sourceDigest === proposal.sourceDigest &&
    journal.sourceProjectId === proposal.sourceProjectId &&
    journal.targetProjectRoot === proposal.targetProjectRoot &&
    journalTargetMatches(journal, proposal) &&
    journal.expiresOn === proposal.expiresOn &&
    Array.isArray(journal.taskIds) &&
    JSON.stringify(journal.taskIds) === JSON.stringify(taskIdsForProposal(proposal));
  if (!matches) throw new Error('Restore journal identity does not match the proposal');
  assertJournalTimestamps(journal);
  return journal;
}

function writeJournal(
  stateRoot: string,
  proposal: BackupRestoreProposal,
  phase: 'pending' | 'complete',
): void {
  const root = backupRegistryRoot(stateRoot);
  const path = journalPath(stateRoot, proposal.proposalId);
  assertSafePath(root, path);
  withMemoryLock(
    root,
    () => {
      const existing = existsSync(path) ? readJournalFile(path) : undefined;
      const journal: RestoreJournal = {
        schemaVersion: 1,
        proposalId: proposal.proposalId,
        bundleId: proposal.bundleId,
        bundleDigest: proposal.bundleDigest,
        sourceDigest: proposal.sourceDigest,
        sourceProjectId: proposal.sourceProjectId,
        targetProjectRoot: proposal.targetProjectRoot,
        targetMemoryRoot: proposal.targetMemoryRoot,
        expiresOn: proposal.expiresOn,
        taskIds: taskIdsForProposal(proposal),
        phase,
        startedAt: existing?.startedAt ?? new Date().toISOString(),
        ...(phase === 'complete' ? { completedAt: new Date().toISOString() } : {}),
      };
      atomicWrite(path, `${JSON.stringify(journal, null, 2)}\n`, 0o600);
    },
    [],
    { directoryMode: 0o700 },
  );
}

export function writePendingRestore(stateRoot: string, proposal: BackupRestoreProposal): void {
  writeJournal(stateRoot, proposal, 'pending');
}

export function writeCompletedRestore(stateRoot: string, proposal: BackupRestoreProposal): void {
  writeJournal(stateRoot, proposal, 'complete');
}

export function hasCompletedTransfer(
  stateRoot: string,
  proposal: BackupRestoreProposal,
  taskId: string,
): boolean {
  const directory = join(backupRegistryRoot(stateRoot), 'restores');
  if (!existsSync(directory)) return false;
  if (!lstatSync(directory).isDirectory() || lstatSync(directory).isSymbolicLink()) {
    throw new Error('Invalid restore journal directory');
  }
  const candidates = readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.name.endsWith('.json'))
    .slice(0, 512);
  for (const entry of candidates) {
    if (!entry.isFile() || entry.isSymbolicLink()) throw new Error('Invalid restore journal entry');
    const journal = readJournalFile(join(directory, entry.name));
    if (!Array.isArray(journal.taskIds)) throw new Error('Invalid restore journal task identities');
    if (
      journal.bundleDigest !== proposal.bundleDigest ||
      journal.targetProjectRoot !== proposal.targetProjectRoot ||
      !journal.taskIds.includes(taskId)
    ) {
      continue;
    }
    if (
      journal.schemaVersion !== 1 ||
      journal.bundleId !== proposal.bundleId ||
      journal.sourceDigest !== proposal.sourceDigest ||
      journal.sourceProjectId !== proposal.sourceProjectId ||
      !journalTargetMatches(journal, proposal) ||
      journal.expiresOn !== proposal.expiresOn
    ) {
      throw new Error('Transfer journal identity does not match the restored Task');
    }
    assertJournalTimestamps(journal);
    return true;
  }
  return false;
}
