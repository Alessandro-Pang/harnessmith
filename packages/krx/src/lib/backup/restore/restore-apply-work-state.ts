import type { Io, Runtime } from '../../../types.js';
import {
  centralProjectMemoryRoot,
  ensureCentralProjectRecord,
  initializeCentralStore,
} from '../../memory/project/central-store.js';
import { ensureProjectBinding, readProjectBinding } from '../../memory/project/project-binding.js';
import type { ProjectBinding } from '../../memory/project/project-registry-files.js';
import { initializeStorageRoot } from '../../memory/storage/storage-layout.js';
import { readProjectRemoteUrls } from '../../workspace/project-remotes.js';
import { resolveProjectRoot } from '../../workspace/project-snapshot.js';
import { inspectProjectBackup } from '../bundle/backup-contract.js';
import { triggerSyncTestFault } from '../sync/sync-test-faults.js';
import type { BackupRestoreResult } from './backup-restore.js';
import {
  readCompletedRestore,
  writeCompletedRestore,
  writePendingRestore,
} from './restore-journal.js';
import { type BackupRestoreProposal, planProjectBackupRestoreDetailed } from './restore-plan.js';
import { restoreTaskWorkState } from './task-restore.js';

function assertNoRestoreConflicts(proposal: BackupRestoreProposal): void {
  if (proposal.conflicts.length > 0) {
    throw new Error(
      `Restore has conflicts: ${proposal.conflicts
        .map((conflict) => `${conflict.path} (${conflict.reasonCode})`)
        .join(', ')}`,
    );
  }
}

/**
 * File-based Task/handoff work-state restore into the independent central Task
 * store (`projects/<id>/tasks`). Memory records are never written here; schema 2
 * handoffs are re-captured through the storage writer by `restoreTaskWorkState`.
 */
export function applyWorkStateRestore(
  runtime: Runtime,
  bundleRoot: string,
  targetRoot: string,
  proposalId: string,
  io: Io,
): BackupRestoreResult {
  const inspected = inspectProjectBackup(bundleRoot);
  const root = resolveProjectRoot(targetRoot);
  const project = inspected.manifest.project;
  if (!project) throw new Error('Project work-state bundle is missing its project identity');
  const binding = ensureProjectBinding({
    stateRoot: runtime.stateRoot,
    projectRoot: root,
    remoteUrls: readProjectRemoteUrls(root),
    projectId: project.projectId,
    identityHint: project,
  });
  initializeCentralStore(runtime);
  ensureCentralProjectRecord(runtime, binding.projectId);
  // The bound central context requires a managed Memory root to exist; schema 2
  // handoff briefs are also re-captured into it. Tasks stay in the Task store.
  initializeStorageRoot(centralProjectMemoryRoot(runtime, binding.projectId));
  const plan = planProjectBackupRestoreDetailed({ runtime, bundleRoot, projectRoot: root });
  if (plan.proposal.proposalId !== proposalId) {
    const journal = readCompletedRestore(runtime.stateRoot, plan.proposal, proposalId);
    if (!journal) {
      throw new Error('Restore proposal is stale, changed, or no longer applicable');
    }
    assertNoRestoreConflicts(plan.proposal);
    if (!plan.proposal.resources.every((resource) => resource.action === 'already-present')) {
      throw new Error('Restore proposal is stale, changed, or no longer applicable');
    }
  } else {
    assertNoRestoreConflicts(plan.proposal);
    writePendingRestore(runtime.stateRoot, plan.proposal);
    restoreTaskWorkState(runtime, inspected, root, io);
  }
  let current: ProjectBinding | undefined;
  try {
    triggerSyncTestFault('write-restore-completion');
    current = readProjectBinding(runtime.stateRoot, root);
    if (!current || current.projectId !== plan.proposal.sourceProjectId) {
      throw new Error('Restore binding does not match the bundle identity');
    }
    writeCompletedRestore(runtime.stateRoot, { ...plan.proposal, proposalId });
  } catch (error) {
    throw new Error(`Restore content was applied, but finalization failed: ${String(error)}`, {
      cause: error instanceof Error ? error : undefined,
    });
  }
  return {
    proposalId,
    projectId: current.projectId,
    workspaceId: current.workspaceId,
    importedPaths: plan.proposal.resources
      .filter((resource) => resource.action === 'create' || resource.action === 'transfer')
      .map((resource) => resource.targetPath),
    alreadyPresentPaths: plan.proposal.resources
      .filter((resource) => resource.action === 'already-present')
      .map((resource) => resource.targetPath),
    taskIds: plan.transfers.map((transfer) => transfer.taskId),
    appliedKeys: [],
    status: 'complete',
  };
}
