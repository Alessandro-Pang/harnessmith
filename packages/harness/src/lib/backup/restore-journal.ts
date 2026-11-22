import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { readBoundedRegularFile } from '../filesystem/bounded-file.js';
import { atomicWrite } from '../filesystem/files.js';
import { assertSafePath } from '../filesystem/safe-path.js';
import { withMemoryLock } from '../memory/memory-lock.js';
import { backupRegistryRoot } from './registry-files.js';
import type { BackupRestoreProposal } from './restore-plan.js';

interface RestoreJournal {
  schemaVersion: 1;
  proposalId: string;
  bundleId: string;
  bundleDigest: string;
  sourceDigest: string;
  sourceProjectId: string;
  targetProjectRoot: string;
  expiresOn: string;
  taskIds: string[];
  completedAt: string;
}

function validDigest(value: unknown): value is string {
  return typeof value === 'string' && /^sha256:[a-f0-9]{64}$/.test(value);
}

function taskIdsForProposal(proposal: BackupRestoreProposal): string[] {
  return proposal.resources
    .map((resource) => resource.targetTaskId)
    .filter((taskId): taskId is string => Boolean(taskId))
    .sort();
}

function journalPath(stateRoot: string, proposalId: string): string {
  if (!validDigest(proposalId)) throw new Error('Invalid restore proposal ID');
  return join(
    backupRegistryRoot(stateRoot),
    'restores',
    `${createHash('sha256').update(proposalId).digest('hex')}.json`,
  );
}

export function readCompletedRestore(
  stateRoot: string,
  proposal: BackupRestoreProposal,
  requestedProposalId = proposal.proposalId,
): RestoreJournal | undefined {
  const path = journalPath(stateRoot, requestedProposalId);
  if (!existsSync(path)) return undefined;
  const journal = JSON.parse(
    readBoundedRegularFile(path, { maxBytes: 64 * 1024, subject: 'Restore journal' }).content,
  ) as RestoreJournal;
  const matches =
    journal.schemaVersion === 1 &&
    journal.proposalId === requestedProposalId &&
    journal.bundleId === proposal.bundleId &&
    journal.bundleDigest === proposal.bundleDigest &&
    journal.sourceDigest === proposal.sourceDigest &&
    journal.sourceProjectId === proposal.sourceProjectId &&
    journal.targetProjectRoot === proposal.targetProjectRoot &&
    journal.expiresOn === proposal.expiresOn &&
    Array.isArray(journal.taskIds) &&
    JSON.stringify(journal.taskIds) === JSON.stringify(taskIdsForProposal(proposal)) &&
    typeof journal.completedAt === 'string';
  if (!matches) throw new Error('Restore journal identity does not match the proposal');
  return journal;
}

export function writeCompletedRestore(stateRoot: string, proposal: BackupRestoreProposal): void {
  const root = backupRegistryRoot(stateRoot);
  const path = journalPath(stateRoot, proposal.proposalId);
  assertSafePath(root, path);
  withMemoryLock(
    root,
    () => {
      const journal: RestoreJournal = {
        schemaVersion: 1,
        proposalId: proposal.proposalId,
        bundleId: proposal.bundleId,
        bundleDigest: proposal.bundleDigest,
        sourceDigest: proposal.sourceDigest,
        sourceProjectId: proposal.sourceProjectId,
        targetProjectRoot: proposal.targetProjectRoot,
        expiresOn: proposal.expiresOn,
        taskIds: taskIdsForProposal(proposal),
        completedAt: new Date().toISOString(),
      };
      atomicWrite(path, `${JSON.stringify(journal, null, 2)}\n`, 0o600);
    },
    [],
    { directoryMode: 0o700 },
  );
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
    const journal = JSON.parse(
      readBoundedRegularFile(join(directory, entry.name), {
        maxBytes: 64 * 1024,
        subject: 'Restore journal',
      }).content,
    ) as RestoreJournal;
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
      journal.expiresOn !== proposal.expiresOn
    ) {
      throw new Error('Transfer journal identity does not match the restored Task');
    }
    return true;
  }
  return false;
}
