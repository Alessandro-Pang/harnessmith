import { existsSync, mkdirSync, readdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import type { Runtime } from '../../types.js';
import { readBoundedRegularFile } from '../filesystem/bounded-file.js';
import { atomicWrite } from '../filesystem/files.js';
import { sha256Text } from '../filesystem/sha256.js';
import { centralProjectMemoryRoot, projectMemoryStoreRoot } from '../memory/central-store.js';
import { readProjectIdentity } from '../memory/project-binding.js';
import { bindingPath, type ProjectBinding } from '../memory/project-registry-files.js';
import type { ProjectMemoryMigrationProposal } from './project-memory-migration.js';

export interface MigrationJournal {
  schemaVersion: 1;
  proposalId: string;
  status: 'pending' | 'complete' | 'rolled-back' | 'failed';
  appliedDigest: string;
  targetMemoryRoot: string;
  recoveryPath?: string;
  proposal?: ProjectMemoryMigrationProposal;
  bindingPreimage?: ProjectBinding;
  bindingTarget?: ProjectBinding;
}

const journalStatuses = ['pending', 'complete', 'rolled-back', 'failed'];

export function migrationJournalPath(runtime: Runtime, id: string): string {
  return join(
    projectMemoryStoreRoot(runtime),
    'migrations',
    `${id.replace(/[^a-zA-Z0-9]/g, '')}.json`,
  );
}

export function writeMigrationJournal(runtime: Runtime, journal: MigrationJournal): void {
  atomicWrite(
    migrationJournalPath(runtime, journal.proposalId),
    `${JSON.stringify(journal, null, 2)}\n`,
    0o600,
  );
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

export function sameJsonValue(left: unknown, right: unknown): boolean {
  return stableStringify(left) === stableStringify(right);
}

export function migrationProposalDigest(
  proposal: Omit<ProjectMemoryMigrationProposal, 'proposalId'>,
): string {
  return sha256Text(JSON.stringify(proposal));
}

function parseMigrationJournal(path: string): MigrationJournal {
  const journal = JSON.parse(
    readBoundedRegularFile(path, {
      maxBytes: 64 * 1024,
      subject: 'Project Memory migration journal',
    }).content,
  ) as MigrationJournal;
  if (
    journal.schemaVersion !== 1 ||
    typeof journal.proposalId !== 'string' ||
    !journalStatuses.includes(journal.status) ||
    typeof journal.appliedDigest !== 'string' ||
    typeof journal.targetMemoryRoot !== 'string'
  ) {
    throw new Error('Invalid migration journal');
  }
  return journal;
}

export function readMigrationJournal(runtime: Runtime, id: string): MigrationJournal | undefined {
  const path = migrationJournalPath(runtime, id);
  if (!existsSync(path)) return undefined;
  const journal = parseMigrationJournal(path);
  if (journal.proposalId !== id) throw new Error('Invalid migration journal');
  return journal;
}

export function listMigrationJournals(runtime: Runtime): MigrationJournal[] {
  const directory = join(projectMemoryStoreRoot(runtime), 'migrations');
  if (!existsSync(directory)) return [];
  return readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
    .map((entry) => parseMigrationJournal(join(directory, entry.name)));
}

export function writeCentralProjectRecord(
  runtime: Runtime,
  targetParent: string,
  projectId: string,
): void {
  const identity = readProjectIdentity(runtime.stateRoot, projectId);
  atomicWrite(
    join(targetParent, 'project.json'),
    `${JSON.stringify({ schemaVersion: 1, projectId: identity.projectId, displayName: identity.displayName, remoteAliases: identity.remoteAliases }, null, 2)}\n`,
    0o600,
  );
}

/**
 * A pending journal is only trusted when its full proposal identity, digest,
 * and binding preimage/target pair are internally consistent and match the
 * canonical central layout. Arbitrary journal bytes never authorize a write.
 */
export function assertPendingMigrationJournal(
  runtime: Runtime,
  journal: MigrationJournal,
  expectedProposalId: string,
): {
  proposal: ProjectMemoryMigrationProposal;
  bindingPreimage: ProjectBinding;
  bindingTarget: ProjectBinding;
} {
  const { proposal, bindingPreimage, bindingTarget } = journal;
  if (!proposal || !bindingPreimage || !bindingTarget) {
    throw new Error('Pending migration journal is missing its identity fields');
  }
  const { proposalId: _proposalId, ...identity } = proposal;
  if (
    proposal.proposalId !== expectedProposalId ||
    migrationProposalDigest(identity) !== expectedProposalId ||
    journal.appliedDigest !== proposal.sourceDigest ||
    journal.targetMemoryRoot !== proposal.targetMemoryRoot ||
    proposal.targetMemoryRoot !== centralProjectMemoryRoot(runtime, proposal.targetProjectId) ||
    bindingPreimage.projectRoot !== proposal.sourceProjectRoot ||
    !sameJsonValue(bindingTarget, { ...bindingPreimage, memoryLayout: 'central' })
  ) {
    throw new Error('Pending migration journal identity does not match its proposal');
  }
  return { proposal, bindingPreimage, bindingTarget };
}

/**
 * Moves a published central target and its project record into the store
 * trash and restores the binding preimage. Never deletes data recursively.
 */
export function quarantineCentralTarget(
  runtime: Runtime,
  proposal: Pick<
    ProjectMemoryMigrationProposal,
    'proposalId' | 'targetProjectId' | 'targetMemoryRoot'
  >,
  preimage: ProjectBinding,
): string {
  const recoveryRoot = join(
    projectMemoryStoreRoot(runtime),
    '.trash',
    proposal.proposalId.replace(/[^a-zA-Z0-9]/g, ''),
  );
  mkdirSync(recoveryRoot, { recursive: true, mode: 0o700 });
  const uniqueChild = (base: string): string => {
    let candidate = join(recoveryRoot, base);
    for (let index = 2; existsSync(candidate); index += 1) {
      candidate = join(recoveryRoot, `${base}-${index}`);
    }
    return candidate;
  };
  if (existsSync(proposal.targetMemoryRoot)) {
    renameSync(proposal.targetMemoryRoot, uniqueChild('agent-docs'));
  }
  const projectRecord = join(
    projectMemoryStoreRoot(runtime),
    'projects',
    proposal.targetProjectId,
    'project.json',
  );
  if (existsSync(projectRecord)) renameSync(projectRecord, uniqueChild('project.json'));
  atomicWrite(
    bindingPath(runtime.stateRoot, preimage.projectRoot),
    `${JSON.stringify({ ...preimage, memoryLayout: 'legacy' }, null, 2)}\n`,
    0o600,
  );
  return recoveryRoot;
}
