import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { sha256Prefixed as sha256Text } from '@kyrbis/shared/text/sha256';
import type { Runtime } from '../../../types.js';
import { canonicalJsonString } from '../../memory/storage/canonical-json.js';
import { taskBelongsToCheckout, taskPath } from '../../task/task-store.js';
import type { BackupResourceContent, InspectedBackup } from '../bundle/backup-contract.js';
import { closedTaskHistoryPattern } from '../bundle/backup-paths.js';
import { readHandoffTransferBrief } from '../bundle/handoff-transfer.js';
import { hasCompletedTransfer } from './restore-journal.js';
import type { BackupRestoreProposal, DetailedRestorePlan } from './restore-plan.js';
import {
  fileAction,
  identityConflicts,
  type PlannedResource,
  rejectDuplicateTargets,
} from './restore-plan-shared.js';
import {
  readTransferBrief,
  transferMatchesExisting,
  transferTaskId,
} from './task-transfer-brief.js';

function planTransferResource(
  runtime: Runtime,
  source: BackupResourceContent,
  root: string,
  inspected: InspectedBackup,
  expiresOn: string,
  taskRoot: string,
): PlannedResource {
  const brief = readTransferBrief(source);
  if (source.path !== `transfer/${brief.sourceTaskId}.json`) {
    return {
      proposal: {
        path: source.path,
        role: source.role,
        sourceDigest: source.sha256,
        action: 'conflict',
        targetPath: join(taskRoot, source.path),
      },
      conflict: { path: source.path, reasonCode: 'transfer-identity-mismatch' },
    };
  }
  const taskId = transferTaskId(
    inspected.manifest.bundleDigest,
    brief.sourceTaskId,
    brief.objective,
  );
  const targetPath = taskPath(root, taskId, taskRoot);
  const proposal: BackupRestoreProposal = {
    schemaVersion: 2,
    action: 'restore',
    kind: 'work-state',
    proposalId: '',
    bundleId: inspected.manifest.bundleId,
    bundleDigest: inspected.manifest.bundleDigest,
    sourceDigest: inspected.manifest.sourceDigest,
    scope: 'project',
    sourceProjectId: inspected.manifest.project?.projectId ?? null,
    targetProjectRoot: root,
    targetMemoryRoot: taskRoot,
    targetTaskRoot: taskRoot,
    expiresOn,
    records: [],
    controls: null,
    resources: [],
    conflicts: [],
    revivalDisclosure: null,
  };
  const action = existsSync(targetPath)
    ? taskBelongsToCheckout(root, taskId, taskRoot) &&
      transferMatchesExisting(root, taskId, brief, taskRoot) &&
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

function planHandoffResource(
  source: BackupResourceContent,
  inspected: InspectedBackup,
  taskRoot: string,
): PlannedResource {
  const brief = readHandoffTransferBrief(source);
  const base = { path: source.path, role: source.role, sourceDigest: source.sha256 };
  const taskSource = inspected.resources.find(
    (resource) =>
      resource.role === 'transfer-brief' && resource.path === `transfer/${brief.sourceTaskId}.json`,
  );
  if (!taskSource) {
    return {
      proposal: { ...base, action: 'conflict', targetPath: join(taskRoot, source.path) },
      conflict: { path: source.path, reasonCode: 'handoff-task-transfer-missing' },
    };
  }
  const taskBrief = readTransferBrief(taskSource);
  if (taskBrief.sourceTaskId !== brief.sourceTaskId) {
    return {
      proposal: { ...base, action: 'conflict', targetPath: join(taskRoot, source.path) },
      conflict: { path: source.path, reasonCode: 'handoff-task-binding-mismatch' },
    };
  }
  if (brief.nextAction.trim() !== taskBrief.nextAction.trim()) {
    return {
      proposal: { ...base, action: 'conflict', targetPath: join(taskRoot, source.path) },
      conflict: { path: source.path, reasonCode: 'handoff-task-drift' },
    };
  }
  const taskId = transferTaskId(
    inspected.manifest.bundleDigest,
    taskBrief.sourceTaskId,
    taskBrief.objective,
  );
  // The handoff is re-captured through the schema 2 writer at apply time; the
  // plan only records the coordinated transfer identity.
  return {
    proposal: {
      ...base,
      action: 'transfer',
      targetPath: join(taskRoot, source.path),
      targetTaskId: taskId,
    },
  };
}

function planDocumentResource(source: BackupResourceContent, taskRoot: string): PlannedResource {
  const targetPath = join(taskRoot, source.path);
  const planned = fileAction(taskRoot, targetPath, source.content);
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
  };
}

function isHandoffTransfer(source: BackupResourceContent): boolean {
  try {
    return (
      (JSON.parse(source.content) as { format?: unknown }).format === 'kyrbis-handoff-transfer'
    );
  } catch {
    return false;
  }
}

/**
 * Plan the file-based Task work-state restore against the central Task root.
 * Only transfer briefs and closed task history are file-based work state;
 * schema 2 record pairs, profiles and deletion controls restore exclusively
 * through the record plan, and raw legacy sensitive Markdown is rejected at
 * bundle inspection before any plan exists.
 */
export function planWorkStateRestore(
  runtime: Runtime,
  inspected: InspectedBackup,
  root: string,
  taskRoot: string,
  expiresOn: string,
): DetailedRestorePlan {
  const conflicts = identityConflicts(runtime, inspected, root);
  const workStateResources = inspected.resources.filter(
    (source) => source.role === 'transfer-brief' || closedTaskHistoryPattern.test(source.path),
  );
  const planned = workStateResources.map((source) => {
    if (source.role !== 'transfer-brief') return planDocumentResource(source, taskRoot);
    return isHandoffTransfer(source)
      ? planHandoffResource(source, inspected, taskRoot)
      : planTransferResource(runtime, source, root, inspected, expiresOn, taskRoot);
  });
  rejectDuplicateTargets(planned);
  const proposal: BackupRestoreProposal = {
    schemaVersion: 2,
    action: 'restore',
    kind: 'work-state',
    proposalId: '',
    bundleId: inspected.manifest.bundleId,
    bundleDigest: inspected.manifest.bundleDigest,
    sourceDigest: inspected.manifest.sourceDigest,
    scope: 'project',
    sourceProjectId: inspected.manifest.project?.projectId ?? null,
    targetProjectRoot: root,
    targetMemoryRoot: taskRoot,
    targetTaskRoot: taskRoot,
    expiresOn,
    records: [],
    controls: null,
    resources: planned.map((resource) => resource.proposal),
    conflicts: [...conflicts, ...planned.flatMap((resource) => resource.conflict ?? [])],
    revivalDisclosure: null,
  };
  proposal.proposalId = sha256Text(
    canonicalJsonString({
      schemaVersion: proposal.schemaVersion,
      action: proposal.action,
      kind: proposal.kind,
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
    handoffs: [],
    staged: [],
  };
}
