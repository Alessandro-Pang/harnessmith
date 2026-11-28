import { join } from 'node:path';
import type { Runtime } from '../../../types.js';
import type { BackupResourceContent, InspectedBackup } from '../bundle/backup-contract.js';
import { readHandoffTransferBrief, restoredHandoffDocument } from '../bundle/handoff-transfer.js';
import { fileAction, type PlannedResource } from './restore-plan-shared.js';
import { readTransferBrief, transferTaskId } from './task-restore.js';

export function handoffTransferFormat(source: BackupResourceContent): boolean {
  try {
    const value = JSON.parse(source.content) as { format?: unknown };
    return value.format === 'harnessmith-handoff-transfer';
  } catch {
    return false;
  }
}

export function planHandoffResource(
  runtime: Runtime,
  source: BackupResourceContent,
  root: string,
  inspected: InspectedBackup,
  memoryRoot: string,
): PlannedResource {
  const brief = readHandoffTransferBrief(source);
  const base = { path: source.path, role: source.role, sourceDigest: source.sha256 };
  // A handoff never constructs a Task on its own: it must coordinate with the
  // task transfer brief for the same source task inside this bundle.
  const taskSource = inspected.resources.find(
    (resource) =>
      resource.role === 'transfer-brief' && resource.path === `transfer/${brief.sourceTaskId}.json`,
  );
  if (!taskSource) {
    return {
      proposal: { ...base, action: 'conflict', targetPath: join(memoryRoot, brief.sourcePath) },
      conflict: { path: source.path, reasonCode: 'handoff-task-transfer-missing' },
    };
  }
  const taskBrief = readTransferBrief(taskSource);
  // The filename lookup alone is not an identity proof: the brief's internal
  // source task id must match the handoff binding before any task id is derived.
  if (taskBrief.sourceTaskId !== brief.sourceTaskId) {
    return {
      proposal: { ...base, action: 'conflict', targetPath: join(memoryRoot, brief.sourcePath) },
      conflict: { path: source.path, reasonCode: 'handoff-task-binding-mismatch' },
    };
  }
  const taskId = transferTaskId(
    inspected.manifest.bundleDigest,
    taskBrief.sourceTaskId,
    taskBrief.objective,
  );
  if (brief.nextAction.trim() !== taskBrief.nextAction.trim()) {
    return {
      proposal: {
        ...base,
        action: 'conflict',
        targetPath: join(memoryRoot, brief.sourcePath),
        targetTaskId: taskId,
      },
      conflict: { path: source.path, reasonCode: 'handoff-task-drift' },
    };
  }
  const restored = restoredHandoffDocument(
    runtime,
    brief,
    taskId,
    root,
    memoryRoot,
    inspected.manifest.bundleDigest,
  );
  const planned = fileAction(memoryRoot, restored.path, restored.content);
  return {
    proposal: {
      ...base,
      action: planned.action,
      targetPath: restored.path,
      targetTaskId: taskId,
    },
    ...(planned.action === 'create'
      ? {
          handoff: {
            path: restored.path,
            content: restored.content,
            title: restored.title,
            taskId,
          },
        }
      : {}),
    ...(planned.action === 'conflict'
      ? { conflict: { path: restored.path, reasonCode: 'target-content-conflict' } }
      : {}),
  };
}
