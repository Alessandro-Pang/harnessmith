import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { atomicWrite } from '@kyrbis/shared/filesystem/atomic-write';
import { sha256Prefixed as sha256Text } from '@kyrbis/shared/text/sha256';
import type { Runtime } from '../../types.js';
import { sameJsonValue } from '../contract/json-identity.js';
import { readBoundedRegularFile } from '../filesystem/bounded-file.js';
import {
  backupRegistryRoot,
  type ProjectBinding,
} from '../memory/project/project-registry-files.js';
import type { ProjectMoveProposal } from './project-move.js';

export { sameJsonValue } from '../contract/json-identity.js';

export interface MoveJournal {
  schemaVersion: 2;
  proposalId: string;
  status: 'pending' | 'complete' | 'failed';
  proposal: ProjectMoveProposal;
  oldBinding: ProjectBinding;
  newBinding: ProjectBinding;
  sourceDigest: string;
  rebasedDigest?: string;
  /** Whether the source checkout had a valid projection when the move began. */
  projection: boolean;
}

const moveJournalStatuses = ['pending', 'complete', 'failed'];

function moveJournalPath(runtime: Runtime, id: string): string {
  return join(
    backupRegistryRoot(runtime.stateRoot),
    'moves',
    `${id.replace(/[^a-zA-Z0-9]/g, '')}.json`,
  );
}

export function writeMoveJournal(runtime: Runtime, journal: MoveJournal): void {
  atomicWrite(
    moveJournalPath(runtime, journal.proposalId),
    `${JSON.stringify(journal, null, 2)}\n`,
    0o600,
  );
}

function parseMoveJournal(path: string): MoveJournal {
  const journal = JSON.parse(
    readBoundedRegularFile(path, { maxBytes: 64 * 1024, subject: 'Project move journal' }).content,
  ) as MoveJournal;
  if (
    journal.schemaVersion !== 2 ||
    typeof journal.proposalId !== 'string' ||
    !moveJournalStatuses.includes(journal.status) ||
    !journal.proposal ||
    journal.proposal.schemaVersion !== 2 ||
    typeof journal.proposal.targetMemoryRoot !== 'string' ||
    typeof journal.proposal.targetTaskRoot !== 'string' ||
    typeof journal.proposal.storeId !== 'string' ||
    !journal.oldBinding ||
    journal.oldBinding.schemaVersion !== 2 ||
    !journal.newBinding ||
    journal.newBinding.schemaVersion !== 2 ||
    typeof journal.sourceDigest !== 'string' ||
    typeof journal.projection !== 'boolean'
  ) {
    throw new Error('Invalid project move journal');
  }
  return journal;
}

export function readMoveJournal(runtime: Runtime, id: string): MoveJournal | undefined {
  const path = moveJournalPath(runtime, id);
  if (!existsSync(path)) return undefined;
  const journal = parseMoveJournal(path);
  if (journal.proposalId !== id) throw new Error('Invalid project move journal');
  return journal;
}

function listMoveJournals(runtime: Runtime): MoveJournal[] {
  const directory = join(backupRegistryRoot(runtime.stateRoot), 'moves');
  if (!existsSync(directory)) return [];
  return readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
    .map((entry) => parseMoveJournal(join(directory, entry.name)));
}

export function moveProposalDigest(proposal: Omit<ProjectMoveProposal, 'proposalId'>): string {
  return sha256Text(JSON.stringify(proposal));
}

/** A move journal only authorizes recovery when its full identity is consistent. */
export function assertMoveJournalIdentity(journal: MoveJournal, expectedProposalId: string): void {
  const { proposalId: _proposalId, ...identity } = journal.proposal;
  if (
    journal.proposalId !== expectedProposalId ||
    journal.proposal.proposalId !== expectedProposalId ||
    moveProposalDigest(identity) !== expectedProposalId ||
    journal.sourceDigest !== journal.proposal.sourceDigest ||
    journal.oldBinding.projectRoot !== journal.proposal.oldRoot ||
    journal.newBinding.projectRoot !== journal.proposal.newRoot ||
    journal.newBinding.projectId !== journal.oldBinding.projectId ||
    journal.newBinding.storeId !== journal.oldBinding.storeId ||
    journal.proposal.storeId !== journal.oldBinding.storeId ||
    !sameJsonValue(journal.newBinding, {
      ...journal.oldBinding,
      workspaceId: journal.newBinding.workspaceId,
      projectRoot: journal.newBinding.projectRoot,
      createdAt: journal.newBinding.createdAt,
    })
  ) {
    throw new Error('Move journal identity does not match its proposal');
  }
}

export function findPendingMoveJournal(
  runtime: Runtime,
  oldRoot: string,
  newRoot: string,
): MoveJournal | undefined {
  return listMoveJournals(runtime).find(
    (journal) =>
      journal.status === 'pending' &&
      journal.proposal.oldRoot === oldRoot &&
      journal.proposal.newRoot === newRoot,
  );
}
