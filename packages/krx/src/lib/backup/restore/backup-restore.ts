import { assertRuntimeCanMutate } from '../../../runtime.js';
import type { Io, Runtime } from '../../../types.js';
import {
  centralProjectMemoryRoot,
  ensureCentralProjectRecord,
  initializeCentralStore,
} from '../../memory/project/central-store.js';
import { ensureProjectBinding, readProjectBinding } from '../../memory/project/project-binding.js';
import { initializeStorageRoot } from '../../memory/storage/storage-layout.js';
import { withStorageTransaction } from '../../memory/storage/storage-transaction.js';
import { readProjectRemoteUrls } from '../../workspace/project-remotes.js';
import { resolveProjectRoot } from '../../workspace/project-snapshot.js';
import { inspectProjectBackup } from '../bundle/backup-contract.js';
import { applyRecordRestoreWithinLock, recordRestoreResult } from './restore-apply-records.js';
import { applyWorkStateRestore } from './restore-apply-work-state.js';
import {
  type BackupRestoreProposal,
  planGlobalBackupRestoreDetailed,
  planProjectBackupRestoreDetailed,
} from './restore-plan.js';
import { restoreTaskWorkState } from './task-restore.js';

export function planProjectBackupRestore(options: {
  runtime: Runtime;
  bundleRoot: string;
  projectRoot: string;
}): BackupRestoreProposal {
  return planProjectBackupRestoreDetailed(options).proposal;
}

export function planGlobalBackupRestore(options: {
  runtime: Runtime;
  bundleRoot: string;
}): BackupRestoreProposal {
  return planGlobalBackupRestoreDetailed(options).proposal;
}

export interface BackupRestoreResult {
  proposalId: string;
  projectId: string | null;
  workspaceId: string | null;
  importedPaths: string[];
  alreadyPresentPaths: string[];
  taskIds: string[];
  appliedKeys: string[];
  status: 'complete';
}

/**
 * Schema 2 restore. Record bundles initialize a managed SQLite root under the
 * bundle identity and commit through writeValidated with tombstone protection;
 * work-state bundles keep the file-based Task/handoff transfer path. Restore
 * never overwrites divergent local content and never resurrects a tombstoned
 * identity.
 */
export function applyProjectBackupRestore({
  runtime,
  bundleRoot,
  projectRoot,
  proposalId,
  io = console,
}: {
  runtime: Runtime;
  bundleRoot: string;
  projectRoot: string;
  proposalId: string;
  io?: Io;
}): BackupRestoreResult {
  assertRuntimeCanMutate(runtime);
  const inspected = inspectProjectBackup(bundleRoot);
  if (inspected.manifest.scope === 'global') {
    throw new Error('Global bundles restore through backup restore --global');
  }
  const targetRoot = resolveProjectRoot(projectRoot);
  const existing = readProjectBinding(runtime.stateRoot, targetRoot);
  if (existing && existing.projectId !== inspected.manifest.project?.projectId) {
    throw new Error(`Restore has conflicts: ${targetRoot} (project-identity-conflict)`);
  }
  const hasRecords = inspected.resources.some(
    (resource) =>
      ((resource.role === 'durable' ||
        resource.role === 'closed-history' ||
        resource.role === 'sensitive-history') &&
        (resource.path.startsWith('records/') || resource.path.startsWith('content/'))) ||
      resource.role === 'profile' ||
      resource.role === 'deletion-controls',
  );
  if (!hasRecords) {
    return applyWorkStateRestore(runtime, bundleRoot, targetRoot, proposalId, io);
  }
  const project = inspected.manifest.project;
  if (!project) throw new Error('Project record bundle is missing its project identity');
  const binding = ensureProjectBinding({
    stateRoot: runtime.stateRoot,
    projectRoot: targetRoot,
    remoteUrls: readProjectRemoteUrls(targetRoot),
    projectId: project.projectId,
    identityHint: project,
  });
  initializeCentralStore(runtime);
  ensureCentralProjectRecord(runtime, binding.projectId);
  const memoryRoot = centralProjectMemoryRoot(runtime, binding.projectId);
  initializeStorageRoot(memoryRoot);
  const outcome = withStorageTransaction(runtime, targetRoot, ({ root, db, now }) =>
    applyRecordRestoreWithinLock(runtime, bundleRoot, targetRoot, proposalId, root, db, now),
  );
  const currentBinding = readProjectBinding(runtime.stateRoot, targetRoot);
  const result = recordRestoreResult(proposalId, outcome.plan, {
    projectId: binding.projectId,
    workspaceId: currentBinding?.workspaceId ?? null,
  });
  const hasWorkState = inspected.resources.some(
    (resource) =>
      resource.role === 'transfer-brief' ||
      /^_archive\/\d{4}\/\d{2}\/closed-tasks\//.test(resource.path),
  );
  if (hasWorkState) {
    // Tasks/handoffs restore into the independent central Task store after the
    // Memory record transaction commits; handoffs re-capture via the schema 2 writer.
    result.taskIds = restoreTaskWorkState(runtime, inspected, targetRoot, io).taskIds;
  }
  return result;
}

export function applyGlobalBackupRestore({
  runtime,
  bundleRoot,
  proposalId,
}: {
  runtime: Runtime;
  bundleRoot: string;
  proposalId: string;
}): BackupRestoreResult {
  assertRuntimeCanMutate(runtime);
  initializeStorageRoot(runtime.memoryHome);
  const outcome = withStorageTransaction(runtime, 'global', ({ root, db, now }) =>
    applyRecordRestoreWithinLock(runtime, bundleRoot, undefined, proposalId, root, db, now),
  );
  return recordRestoreResult(proposalId, outcome.plan, {
    projectId: null,
    workspaceId: null,
  });
}
