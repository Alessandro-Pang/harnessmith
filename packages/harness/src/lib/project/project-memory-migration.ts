import { existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { assertRuntimeCanMutate } from '../../runtime.js';
import type { Runtime } from '../../types.js';
import { calendarDate } from '../filesystem/calendar-date.js';
import { atomicWrite } from '../filesystem/files.js';
import { canonicalPath } from '../filesystem/safe-path.js';
import {
  centralProjectMemoryRoot,
  projectMemoryStoreRoot,
  readCentralStoreManifest,
} from '../memory/central-store.js';
import { withMemoryLock } from '../memory/memory-lock.js';
import { validateMemoryPreflight } from '../memory/memory-preflight.js';
import { ensureProjectBinding } from '../memory/project-binding.js';
import { resolveProjectMemoryContext } from '../memory/project-memory-context.js';
import { bindingPath, type ProjectBinding } from '../memory/project-registry-files.js';
import { readProjectRemoteUrls } from '../memory/project-remotes.js';
import {
  migrationEntries,
  migrationEntryPath,
  migrationSourceDigest,
} from './migration-entries.js';
import {
  assertPendingMigrationJournal,
  type MigrationJournal,
  migrationProposalDigest,
  quarantineCentralTarget,
  readMigrationJournal,
  sameJsonValue,
  writeCentralProjectRecord,
  writeMigrationJournal,
} from './project-memory-journal.js';
import {
  completeJournalResult,
  findPendingMigrationJournal,
  recoverPendingMigration,
} from './project-memory-migration-recovery.js';

export interface ProjectMemoryMigrationProposal {
  schemaVersion: 1;
  action: 'migrate-to-central';
  proposalId: string;
  sourceProjectRoot: string;
  sourceMemoryRoot: string;
  sourceDigest: string;
  targetStoreId: string;
  targetProjectId: string;
  targetMemoryRoot: string;
  expiresOn: string;
}

export interface MigrationApplyHooks {
  beforeRename?: () => void;
  beforeRecord?: () => void;
  beforeBinding?: () => void;
  afterBinding?: () => void;
}

function plan(
  runtime: Runtime,
  projectRoot: string,
  binding: ProjectBinding,
): ProjectMemoryMigrationProposal {
  const context = resolveProjectMemoryContext(runtime, projectRoot);
  if (context.rootKind !== 'legacy-project' || context.resolution === 'conflict') {
    throw new Error('Only a writable legacy project can migrate to central storage');
  }
  const store = readCentralStoreManifest(runtime);
  if (!store || store.storeId !== binding.storeId) {
    throw new Error('Project Memory store is not initialized for this binding');
  }
  const entries = migrationEntries(context.memoryRoot);
  const sourceDigest = migrationSourceDigest(entries);
  const targetMemoryRoot = centralProjectMemoryRoot(runtime, binding.projectId);
  if (existsSync(targetMemoryRoot)) throw new Error('Central migration target already exists');
  const proposal: Omit<ProjectMemoryMigrationProposal, 'proposalId'> = {
    schemaVersion: 1,
    action: 'migrate-to-central',
    sourceProjectRoot: context.projectRoot as string,
    sourceMemoryRoot: context.memoryRoot,
    sourceDigest,
    targetStoreId: store.storeId,
    targetProjectId: binding.projectId,
    targetMemoryRoot,
    expiresOn: calendarDate(runtime),
  };
  return { ...proposal, proposalId: migrationProposalDigest(proposal) };
}

function binding(runtime: Runtime, projectRoot: string): ProjectBinding {
  return ensureProjectBinding({
    stateRoot: runtime.stateRoot,
    projectRoot,
    remoteUrls: readProjectRemoteUrls(projectRoot),
  });
}

export function planProjectMemoryMigration(
  runtime: Runtime,
  projectRoot: string,
): ProjectMemoryMigrationProposal {
  const currentBinding = binding(runtime, projectRoot);
  const pending = findPendingMigrationJournal(runtime, projectRoot);
  if (pending) {
    const { proposal, bindingPreimage, bindingTarget } = assertPendingMigrationJournal(
      runtime,
      pending,
      pending.proposalId,
    );
    if (
      !sameJsonValue(currentBinding, bindingPreimage) &&
      !sameJsonValue(currentBinding, bindingTarget)
    ) {
      throw new Error('Pending migration journal does not match the current binding');
    }
    return proposal;
  }
  return plan(runtime, projectRoot, currentBinding);
}

function applyFreshMigration(
  runtime: Runtime,
  projectRoot: string,
  expectedProposalId: string,
  currentBinding: ProjectBinding,
  hooks: MigrationApplyHooks,
) {
  const proposal = plan(runtime, projectRoot, currentBinding);
  if (proposal.proposalId !== expectedProposalId) {
    throw new Error('Migration proposal is stale or source content changed');
  }
  const entries = migrationEntries(proposal.sourceMemoryRoot);
  if (migrationSourceDigest(entries) !== proposal.sourceDigest) {
    throw new Error('Migration source changed after proposal; entries no longer match the digest');
  }
  const bindingTarget = { ...currentBinding, memoryLayout: 'central' as const };
  const journal: MigrationJournal = {
    schemaVersion: 1,
    proposalId: expectedProposalId,
    status: 'pending',
    appliedDigest: proposal.sourceDigest,
    targetMemoryRoot: proposal.targetMemoryRoot,
    proposal,
    bindingPreimage: currentBinding,
    bindingTarget,
  };
  writeMigrationJournal(runtime, journal);
  const staging = join(
    projectMemoryStoreRoot(runtime),
    '.staging',
    expectedProposalId.replace(/[^a-zA-Z0-9]/g, ''),
  );
  rmSync(staging, { recursive: true, force: true });
  const stagingMemory = join(staging, 'agent-docs');
  mkdirSync(stagingMemory, { recursive: true, mode: 0o700 });
  for (const entry of entries) {
    atomicWrite(migrationEntryPath(stagingMemory, entry.path), entry.content, 0o600);
  }
  validateMemoryPreflight(stagingMemory, 'project');
  const targetParent = join(projectMemoryStoreRoot(runtime), 'projects', proposal.targetProjectId);
  mkdirSync(targetParent, { recursive: true, mode: 0o700 });
  hooks.beforeRename?.();
  renameSync(stagingMemory, proposal.targetMemoryRoot);
  try {
    hooks.beforeRecord?.();
    writeCentralProjectRecord(runtime, targetParent, proposal.targetProjectId);
    hooks.beforeBinding?.();
    atomicWrite(
      bindingPath(runtime.stateRoot, currentBinding.projectRoot),
      `${JSON.stringify(bindingTarget, null, 2)}\n`,
      0o600,
    );
    hooks.afterBinding?.();
    writeMigrationJournal(runtime, { ...journal, status: 'complete' });
    return { ...proposal, action: 'migrated' as const };
  } catch (error) {
    const recoveryPath = quarantineCentralTarget(runtime, proposal, currentBinding);
    writeMigrationJournal(runtime, { ...journal, status: 'failed', recoveryPath });
    throw new Error(`Migration failed: ${String(error)}; target quarantined at ${recoveryPath}`, {
      cause: error instanceof Error ? error : undefined,
    });
  }
}

export function applyProjectMemoryMigration(
  runtime: Runtime,
  projectRoot: string,
  expectedProposalId: string,
  hooks: MigrationApplyHooks = {},
) {
  assertRuntimeCanMutate(runtime);
  const currentBinding = binding(runtime, projectRoot);
  const journal = readMigrationJournal(runtime, expectedProposalId);
  if (journal?.status === 'complete') {
    return withMemoryLock(projectMemoryStoreRoot(runtime), () =>
      completeJournalResult(runtime, currentBinding, journal),
    );
  }
  const context = resolveProjectMemoryContext(runtime, projectRoot);
  const legacyRoot =
    context.rootKind === 'legacy-project'
      ? context.memoryRoot
      : join(context.projectRoot ?? canonicalPath(projectRoot), '.agent-docs');
  const apply = () =>
    withMemoryLock(projectMemoryStoreRoot(runtime), () =>
      journal?.status === 'pending'
        ? recoverPendingMigration(runtime, expectedProposalId, journal, currentBinding, hooks)
        : applyFreshMigration(runtime, projectRoot, expectedProposalId, currentBinding, hooks),
    );
  return existsSync(legacyRoot) ? withMemoryLock(legacyRoot, apply) : apply();
}

export { rollbackProjectMemoryMigration, verifyProjectMemory } from './project-memory-rollback.js';
