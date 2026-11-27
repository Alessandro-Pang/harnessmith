import { existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Runtime } from '../../types.js';
import { calendarDate } from '../filesystem/calendar-date.js';
import { atomicWrite } from '../filesystem/files.js';
import { sameCanonicalPath } from '../filesystem/safe-path.js';
import {
  centralProjectMemoryRoot,
  projectMemoryStoreRoot,
  readCentralProjectRecord,
  readCentralStoreManifest,
} from '../memory/central-store.js';
import { validateMemoryPreflight } from '../memory/memory-preflight.js';
import { bindingPath, type ProjectBinding } from '../memory/project-registry-files.js';
import {
  migrationEntries,
  migrationEntryPath,
  migrationSourceDigest,
} from './migration-entries.js';
import {
  assertPendingMigrationJournal,
  listMigrationJournals,
  type MigrationJournal,
  quarantineCentralTarget,
  sameJsonValue,
  writeCentralProjectRecord,
  writeMigrationJournal,
} from './project-memory-journal.js';
import type {
  MigrationApplyHooks,
  ProjectMemoryMigrationProposal,
} from './project-memory-migration.js';

export function completeJournalResult(
  runtime: Runtime,
  currentBinding: ProjectBinding,
  journal: MigrationJournal,
) {
  if (
    currentBinding.memoryLayout !== 'central' ||
    journal.targetMemoryRoot !== centralProjectMemoryRoot(runtime, currentBinding.projectId)
  ) {
    throw new Error(
      'Migration journal is complete but the central binding is not active; refusing to republish legacy data',
    );
  }
  if (!existsSync(journal.targetMemoryRoot)) {
    throw new Error(
      'Central Memory is missing after a completed migration; refusing to republish legacy data',
    );
  }
  if (
    migrationSourceDigest(migrationEntries(journal.targetMemoryRoot)) !== journal.appliedDigest ||
    readCentralProjectRecord(runtime, currentBinding.projectId)?.projectId !==
      currentBinding.projectId
  ) {
    throw new Error(
      'Central Memory is incomplete after a completed migration; refusing to republish legacy data',
    );
  }
  const proposal: ProjectMemoryMigrationProposal = journal.proposal ?? {
    schemaVersion: 1,
    action: 'migrate-to-central',
    proposalId: journal.proposalId,
    sourceProjectRoot: currentBinding.projectRoot,
    sourceMemoryRoot: join(currentBinding.projectRoot, '.agent-docs'),
    sourceDigest: journal.appliedDigest,
    targetStoreId: currentBinding.storeId,
    targetProjectId: currentBinding.projectId,
    targetMemoryRoot: journal.targetMemoryRoot,
    expiresOn: calendarDate(runtime),
  };
  return { ...proposal, action: 'migrated' as const };
}

export function findPendingMigrationJournal(
  runtime: Runtime,
  projectRoot: string,
): MigrationJournal | undefined {
  return listMigrationJournals(runtime).find(
    (journal) =>
      journal.status === 'pending' &&
      Boolean(journal.proposal) &&
      sameCanonicalPath(String(journal.proposal?.sourceProjectRoot), projectRoot),
  );
}

function stagingRoot(runtime: Runtime, proposalId: string): string {
  return join(projectMemoryStoreRoot(runtime), '.staging', proposalId.replace(/[^a-zA-Z0-9]/g, ''));
}

function restoreStagedSnapshot(
  runtime: Runtime,
  journal: MigrationJournal,
  proposal: ProjectMemoryMigrationProposal,
): void {
  const staging = stagingRoot(runtime, proposal.proposalId);
  const stagingMemory = join(staging, 'agent-docs');
  const stagedDigest = existsSync(stagingMemory)
    ? migrationSourceDigest(migrationEntries(stagingMemory))
    : undefined;
  if (stagedDigest !== proposal.sourceDigest) {
    if (
      !existsSync(proposal.sourceMemoryRoot) ||
      migrationSourceDigest(migrationEntries(proposal.sourceMemoryRoot)) !== proposal.sourceDigest
    ) {
      writeMigrationJournal(runtime, { ...journal, status: 'failed' });
      throw new Error('Migration source changed before recovery; the captured snapshot is lost');
    }
    rmSync(staging, { recursive: true, force: true });
    mkdirSync(stagingMemory, { recursive: true, mode: 0o700 });
    for (const entry of migrationEntries(proposal.sourceMemoryRoot)) {
      atomicWrite(migrationEntryPath(stagingMemory, entry.path), entry.content, 0o600);
    }
  }
  validateMemoryPreflight(stagingMemory, 'project');
  mkdirSync(dirname(proposal.targetMemoryRoot), { recursive: true, mode: 0o700 });
  renameSync(stagingMemory, proposal.targetMemoryRoot);
}

/**
 * Deterministic forward recovery of a pending migration after a hard exit.
 * The journal is fully identity-checked first; drifted targets keep the
 * original quarantine safety instead of being republished or deleted.
 */
export function recoverPendingMigration(
  runtime: Runtime,
  expectedProposalId: string,
  journal: MigrationJournal,
  currentBinding: ProjectBinding,
  hooks: MigrationApplyHooks,
) {
  const { proposal, bindingPreimage, bindingTarget } = assertPendingMigrationJournal(
    runtime,
    journal,
    expectedProposalId,
  );
  const store = readCentralStoreManifest(runtime);
  if (!store || store.storeId !== proposal.targetStoreId) {
    throw new Error('Pending migration journal store identity does not match');
  }
  const published = sameJsonValue(currentBinding, bindingTarget);
  if (!published && !sameJsonValue(currentBinding, bindingPreimage)) {
    throw new Error('Pending migration journal does not match the current binding');
  }
  if (existsSync(proposal.targetMemoryRoot)) {
    if (
      migrationSourceDigest(migrationEntries(proposal.targetMemoryRoot)) !== proposal.sourceDigest
    ) {
      const recoveryPath = quarantineCentralTarget(runtime, proposal, bindingPreimage);
      writeMigrationJournal(runtime, { ...journal, status: 'failed', recoveryPath });
      throw new Error(`Pending migration target drifted; target quarantined at ${recoveryPath}`);
    }
  } else {
    if (published) {
      throw new Error('Central Memory is missing after binding publication; rollback required');
    }
    restoreStagedSnapshot(runtime, journal, proposal);
  }
  const targetParent = dirname(proposal.targetMemoryRoot);
  mkdirSync(targetParent, { recursive: true, mode: 0o700 });
  const record = readCentralProjectRecord(runtime, proposal.targetProjectId);
  if (record && record.projectId !== proposal.targetProjectId) {
    throw new Error('Pending migration project record identity does not match');
  }
  if (!record) writeCentralProjectRecord(runtime, targetParent, proposal.targetProjectId);
  if (!published) {
    hooks.beforeBinding?.();
    atomicWrite(
      bindingPath(runtime.stateRoot, bindingPreimage.projectRoot),
      `${JSON.stringify(bindingTarget, null, 2)}\n`,
      0o600,
    );
    hooks.afterBinding?.();
  }
  writeMigrationJournal(runtime, { ...journal, status: 'complete' });
  return { ...proposal, action: 'migrated' as const };
}
