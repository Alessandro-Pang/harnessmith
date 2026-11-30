import type { Io, Runtime } from '../../../types.js';
import { withMemoryLock } from '../../filesystem/locking/memory-lock.js';
import {
  centralProjectMemoryRoot,
  centralProjectTaskRoot,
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
 * Read-only proposal/conflict gate. A drifted replan may only resume through
 * an exactly matching durable journal whose resources are all already present
 * (the crash-replay finalization path); it never re-applies content.
 */
function assertWorkStateRestoreAuthorized(
  stateRoot: string,
  proposal: BackupRestoreProposal,
  proposalId: string,
): void {
  if (proposal.proposalId !== proposalId) {
    const journal = readCompletedRestore(stateRoot, proposal, proposalId);
    if (!journal) {
      throw new Error('Restore proposal is stale, changed, or no longer applicable');
    }
    assertNoRestoreConflicts(proposal);
    if (!proposal.resources.every((resource) => resource.action === 'already-present')) {
      throw new Error('Restore proposal is stale, changed, or no longer applicable');
    }
    return;
  }
  assertNoRestoreConflicts(proposal);
}

/**
 * File-based Task/handoff work-state restore into the independent central Task
 * store (`projects/<id>/tasks`). Memory records are never written here; schema 2
 * handoffs are re-captured through the storage writer by `restoreTaskWorkState`.
 * The read-only plan/proposal/conflict gate runs before any binding, central
 * store or Memory root initialization, and the same identity is recomputed
 * inside the owning Task store lock before content is written.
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
  // Read-only identity pre-check: a foreign binding is rejected without writes.
  const existing = readProjectBinding(runtime.stateRoot, root);
  if (existing && existing.projectId !== project.projectId) {
    throw new Error(`Project is already bound to ${existing.projectId}`);
  }
  const prePlan = planProjectBackupRestoreDetailed({ runtime, bundleRoot, projectRoot: root });
  assertWorkStateRestoreAuthorized(runtime.stateRoot, prePlan.proposal, proposalId);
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
  const taskRoot = centralProjectTaskRoot(runtime, binding.projectId);
  const plan = withMemoryLock(
    taskRoot,
    () => {
      const replan = planProjectBackupRestoreDetailed({ runtime, bundleRoot, projectRoot: root });
      if (replan.proposal.sourceProjectId !== binding.projectId) {
        throw new Error('Restore binding does not match the bundle identity');
      }
      assertWorkStateRestoreAuthorized(runtime.stateRoot, replan.proposal, proposalId);
      return replan;
    },
    [],
    { directoryMode: 0o700 },
  );
  if (plan.proposal.proposalId === proposalId) {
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
