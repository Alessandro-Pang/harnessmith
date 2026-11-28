import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { sha256Prefixed as sha256Text } from '@harnessmith/shared/text/sha256';
import type { Runtime } from '../../../types.js';
import { updateFrontmatter } from '../../contract/frontmatter.js';
import { calendarDate } from '../../filesystem/calendar-date.js';
import { memoryReference } from '../../memory/core/memory-path.js';
import { centralProjectMemoryRoot } from '../../memory/project/central-store.js';
import {
  assertProjectMemoryContextWritable,
  resolveProjectMemoryContext,
} from '../../memory/project/project-memory-context.js';
import { taskBelongsToCheckout, taskPath } from '../../task/task-store.js';
import { resolveProjectRoot } from '../../workspace/project-snapshot.js';
import {
  type BackupResourceContent,
  type InspectedBackup,
  inspectProjectBackup,
} from '../bundle/backup-contract.js';
import { hasCompletedTransfer } from './restore-journal.js';
import { handoffTransferFormat, planHandoffResource } from './restore-plan-handoff.js';
import { sensitiveTargetPath } from './restore-plan-sensitive.js';
import {
  fileAction,
  identityConflicts,
  type PlannedResource,
  type RestoreResourceProposal,
  type RestoreTransferPlan,
  rejectDuplicateTargets,
} from './restore-plan-shared.js';
import { readTransferBrief, transferMatchesExisting, transferTaskId } from './task-restore.js';

export interface BackupRestoreProposal {
  schemaVersion: 1;
  action: 'restore';
  proposalId: string;
  bundleId: string;
  bundleDigest: string;
  sourceDigest: string;
  sourceProjectId: string;
  targetProjectRoot: string;
  targetMemoryRoot: string;
  expiresOn: string;
  resources: RestoreResourceProposal[];
  conflicts: Array<{ path: string; reasonCode: string }>;
}

export interface DetailedRestorePlan {
  proposal: BackupRestoreProposal;
  inspected: InspectedBackup;
  entries: Array<{ path: string; content: string }>;
  durable: Array<{ source: BackupResourceContent; targetPath: string }>;
  transfers: RestoreTransferPlan[];
  handoffs: Array<{ path: string; content: string; title: string; taskId: string }>;
}

function planTransferResource(
  runtime: Runtime,
  source: BackupResourceContent,
  root: string,
  inspected: InspectedBackup,
  expiresOn: string,
  memoryRoot: string,
): PlannedResource {
  const brief = readTransferBrief(source);
  if (source.path !== `transfer/${brief.sourceTaskId}.json`) {
    return {
      proposal: {
        path: source.path,
        role: source.role,
        sourceDigest: source.sha256,
        action: 'conflict',
        targetPath: join(memoryRoot, source.path),
      },
      conflict: { path: source.path, reasonCode: 'transfer-identity-mismatch' },
    };
  }
  const taskId = transferTaskId(
    inspected.manifest.bundleDigest,
    brief.sourceTaskId,
    brief.objective,
  );
  const targetPath = taskPath(root, taskId, memoryRoot);
  const proposal: BackupRestoreProposal = {
    schemaVersion: 1,
    action: 'restore',
    proposalId: '',
    bundleId: inspected.manifest.bundleId,
    bundleDigest: inspected.manifest.bundleDigest,
    sourceDigest: inspected.manifest.sourceDigest,
    sourceProjectId: inspected.manifest.project.projectId,
    targetProjectRoot: root,
    targetMemoryRoot: memoryRoot,
    expiresOn,
    resources: [],
    conflicts: [],
  };
  const action = existsSync(targetPath)
    ? taskBelongsToCheckout(root, taskId, memoryRoot) &&
      transferMatchesExisting(root, taskId, brief, memoryRoot) &&
      hasCompletedTransfer(runtime.stateRoot, proposal, taskId)
      ? 'already-present'
      : 'conflict'
    : 'transfer';
  return {
    proposal: {
      path: source.path,
      role: source.role,
      sourceDigest: source.sha256,
      action,
      targetPath,
      targetTaskId: taskId,
    },
    ...(action === 'conflict'
      ? { conflict: { path: targetPath, reasonCode: 'task-target-conflict' } }
      : { transfer: { brief, taskId, action } }),
  };
}

function planDocumentResource(source: BackupResourceContent, memoryRoot: string): PlannedResource {
  const targetPath =
    source.role === 'sensitive-history'
      ? sensitiveTargetPath(source, memoryRoot)
      : join(memoryRoot, source.path);
  const content =
    source.role === 'sensitive-history'
      ? updateFrontmatter(source.content, { status: 'archived' })
      : source.content;
  const planned = fileAction(memoryRoot, targetPath, content);
  return {
    proposal: {
      path: source.path,
      role: source.role,
      sourceDigest: source.sha256,
      action: planned.action,
      targetPath,
    },
    ...(planned.action === 'create' && planned.path && planned.content !== undefined
      ? { entry: { path: planned.path, content: planned.content } }
      : {}),
    ...(planned.action === 'conflict'
      ? { conflict: { path: targetPath, reasonCode: 'target-content-conflict' } }
      : {}),
    ...(source.role === 'durable' ? { durable: { source, targetPath } } : {}),
  };
}

export function planProjectBackupRestoreDetailed({
  runtime,
  bundleRoot,
  projectRoot,
}: {
  runtime: Runtime;
  bundleRoot: string;
  projectRoot: string;
}): DetailedRestorePlan {
  const inspected = inspectProjectBackup(bundleRoot);
  const root = resolveProjectRoot(projectRoot);
  const context = resolveProjectMemoryContext(runtime, root);
  assertProjectMemoryContextWritable(context);
  // An unbound target restores into the bundle identity's central root; the
  // apply transaction initializes exactly that identity before writing.
  const memoryRoot = context.binding
    ? context.memoryRoot
    : centralProjectMemoryRoot(runtime, inspected.manifest.project.projectId);
  const expiresOn = calendarDate(runtime);
  const conflicts = identityConflicts(runtime, inspected, root);
  const planned = inspected.resources.map((source) => {
    if (source.role !== 'transfer-brief') return planDocumentResource(source, memoryRoot);
    return handoffTransferFormat(source)
      ? planHandoffResource(runtime, source, root, inspected, memoryRoot)
      : planTransferResource(runtime, source, root, inspected, expiresOn, memoryRoot);
  });
  rejectDuplicateTargets(planned);
  const proposal: BackupRestoreProposal = {
    schemaVersion: 1,
    action: 'restore',
    proposalId: '',
    bundleId: inspected.manifest.bundleId,
    bundleDigest: inspected.manifest.bundleDigest,
    sourceDigest: inspected.manifest.sourceDigest,
    sourceProjectId: inspected.manifest.project.projectId,
    targetProjectRoot: root,
    targetMemoryRoot: memoryRoot,
    expiresOn,
    resources: planned.map((resource) => resource.proposal),
    conflicts: [...conflicts, ...planned.flatMap((resource) => resource.conflict ?? [])],
  };
  proposal.proposalId = sha256Text(
    JSON.stringify({
      schemaVersion: proposal.schemaVersion,
      action: proposal.action,
      bundleDigest: proposal.bundleDigest,
      sourceProjectId: proposal.sourceProjectId,
      targetProjectRoot: proposal.targetProjectRoot,
      expiresOn: proposal.expiresOn,
      resources: proposal.resources,
      conflicts: proposal.conflicts,
    }),
  );
  return {
    proposal,
    inspected,
    entries: planned.flatMap((resource) => resource.entry ?? []),
    durable: planned.flatMap((resource) => resource.durable ?? []),
    transfers: planned.flatMap((resource) => resource.transfer ?? []),
    handoffs: planned.flatMap((resource) => resource.handoff ?? []),
  };
}

export function restoredMemoryReference(memoryRoot: string, path: string): string {
  return `memory:${memoryReference(memoryRoot, path)}`;
}
