import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { assertRuntimeCanMutate } from '../../runtime.js';
import type { Runtime } from '../../types.js';
import { canonicalPath } from '../filesystem/safe-path.js';
import { centralProjectMemoryRoot, projectMemoryStoreRoot } from '../memory/central-store.js';
import { withMemoryLock } from '../memory/memory-lock.js';
import { validateMemoryPreflight } from '../memory/memory-preflight.js';
import {
  assertProjectMemoryContextWritable,
  resolveProjectMemoryContext,
} from '../memory/project-memory-context.js';
import { type ProjectBinding, readProjectBinding } from '../memory/project-registry-files.js';
import { migrationEntries, migrationSourceDigest } from './migration-entries.js';
import {
  assertPendingMigrationJournal,
  type MigrationJournal,
  quarantineCentralTarget,
  readMigrationJournal,
  sameJsonValue,
  writeMigrationJournal,
} from './project-memory-journal.js';

function assertLegacyRollbackSafe(legacy: string, journal: MigrationJournal): void {
  if (!existsSync(legacy)) {
    throw new Error(
      'Legacy Memory tree is missing; rollback would leave the project without Memory',
    );
  }
  if (migrationSourceDigest(migrationEntries(legacy)) !== journal.appliedDigest) {
    throw new Error('Legacy Memory changed after migration; rollback is a conflict');
  }
}

function assertCentralUnchanged(journal: MigrationJournal): void {
  if (
    existsSync(journal.targetMemoryRoot) &&
    migrationSourceDigest(migrationEntries(journal.targetMemoryRoot)) !== journal.appliedDigest
  ) {
    throw new Error('Central Memory changed after migration; rollback is a conflict');
  }
}

function rollbackComplete(
  runtime: Runtime,
  projectRoot: string,
  expectedProposalId: string,
  current: ProjectBinding | undefined,
  journal: MigrationJournal,
) {
  if (current?.memoryLayout !== 'central') {
    throw new Error('Project is not using central Memory storage');
  }
  if (journal.targetMemoryRoot !== centralProjectMemoryRoot(runtime, current.projectId)) {
    throw new Error('Migration rollback journal does not match the active project');
  }
  const legacy = join(canonicalPath(projectRoot), '.agent-docs');
  if (!existsSync(legacy)) {
    throw new Error(
      'Legacy Memory tree is missing; rollback would leave the project without Memory',
    );
  }
  return withMemoryLock(legacy, () =>
    withMemoryLock(projectMemoryStoreRoot(runtime), () => {
      assertLegacyRollbackSafe(legacy, journal);
      assertCentralUnchanged(journal);
      const recoveryPath = quarantineCentralTarget(
        runtime,
        {
          proposalId: expectedProposalId,
          targetProjectId: current.projectId,
          targetMemoryRoot: journal.targetMemoryRoot,
        },
        current,
      );
      writeMigrationJournal(runtime, { ...journal, status: 'rolled-back', recoveryPath });
      return { action: 'rolled-back' as const, proposalId: expectedProposalId };
    }),
  );
}

function rollbackPending(
  runtime: Runtime,
  projectRoot: string,
  expectedProposalId: string,
  current: ProjectBinding | undefined,
  journal: MigrationJournal,
) {
  const { proposal, bindingPreimage, bindingTarget } = assertPendingMigrationJournal(
    runtime,
    journal,
    expectedProposalId,
  );
  const published = sameJsonValue(current, bindingTarget);
  if (!published && !sameJsonValue(current, bindingPreimage)) {
    throw new Error('Pending migration journal does not match the current binding');
  }
  const legacy = join(canonicalPath(projectRoot), '.agent-docs');
  if (published && !existsSync(legacy)) {
    throw new Error(
      'Legacy Memory tree is missing; rollback would leave the project without Memory',
    );
  }
  const run = () =>
    withMemoryLock(projectMemoryStoreRoot(runtime), () => {
      if (published) {
        assertLegacyRollbackSafe(legacy, journal);
        assertCentralUnchanged(journal);
      }
      const recoveryPath = quarantineCentralTarget(runtime, proposal, bindingPreimage);
      rmSync(
        join(
          projectMemoryStoreRoot(runtime),
          '.staging',
          expectedProposalId.replace(/[^a-zA-Z0-9]/g, ''),
        ),
        { recursive: true, force: true },
      );
      writeMigrationJournal(runtime, { ...journal, status: 'rolled-back', recoveryPath });
      return { action: 'rolled-back' as const, proposalId: expectedProposalId };
    });
  return existsSync(legacy) ? withMemoryLock(legacy, run) : run();
}

export function rollbackProjectMemoryMigration(
  runtime: Runtime,
  projectRoot: string,
  expectedProposalId: string,
) {
  assertRuntimeCanMutate(runtime);
  const current = readProjectBinding(runtime.stateRoot, projectRoot);
  const journal = readMigrationJournal(runtime, expectedProposalId);
  if (!journal) throw new Error('Migration journal is missing');
  if (journal.status === 'complete') {
    return rollbackComplete(runtime, projectRoot, expectedProposalId, current, journal);
  }
  if (journal.status === 'pending') {
    return rollbackPending(runtime, projectRoot, expectedProposalId, current, journal);
  }
  throw new Error('Migration rollback journal does not match the active project');
}

export function verifyProjectMemory(runtime: Runtime, projectRoot: string) {
  const context = resolveProjectMemoryContext(runtime, projectRoot);
  assertProjectMemoryContextWritable(context);
  validateMemoryPreflight(context.memoryRoot, 'project');
  return {
    valid: true,
    rootKind: context.rootKind,
    resolution: context.resolution,
    memoryRoot: context.memoryRoot,
    projectId: context.projectId,
  };
}
