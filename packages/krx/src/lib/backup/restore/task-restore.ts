import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Io, Runtime, TaskRecord } from '../../../types.js';
import { withMemoryLock } from '../../filesystem/locking/memory-lock.js';
import { escapeCoreLabel, upsertCoreReference } from '../../memory/core/memory-core.js';
import { readMemoryDocument } from '../../memory/core/memory-path.js';
import { validateMemoryPreflight } from '../../memory/core/memory-preflight.js';
import { writeValidated } from '../../memory/core/memory-write.js';
import { captureHandoffStorage } from '../../memory/handoff/handoff-store.js';
import { centralProjectTaskRoot } from '../../memory/project/central-store.js';
import { resolveProjectMemoryContext } from '../../memory/project/project-memory-context.js';
import { initializeTaskStoreSkeleton } from '../../project/task-store-skeleton.js';
import { now, progressDocument } from '../../task/task-model.js';
import { readTask, taskDirectory, taskPath, writeTaskWithProgress } from '../../task/task-store.js';
import { projectSnapshot } from '../../workspace/project-snapshot.js';
import type { BackupResourceContent, InspectedBackup } from '../bundle/backup-contract.js';
import { readHandoffTransferBrief, restoredHandoffOptions } from '../bundle/handoff-transfer.js';
import type { TaskTransferBrief } from '../bundle/task-transfer.js';
import {
  readTransferBrief,
  transferMatchesExisting,
  transferTaskId,
} from './task-transfer-brief.js';

export function transferredTaskEntries(
  runtime: Runtime,
  projectRoot: string,
  brief: TaskTransferBrief,
  newTaskId: string,
  core: string,
  memoryRoot: string,
): { entries: Array<{ path: string; content: string }>; core: string; task: TaskRecord } {
  // Restore binds a fresh local identity: the target binding's projectId and
  // workspaceId plus the target baseline. Source acceptance status, evidence
  // and dependency edges are never inherited; blockedBy resets to empty because
  // source task ids do not exist in the target store.
  const context = resolveProjectMemoryContext(runtime, projectRoot);
  if (context.resolution !== 'bound' || !context.projectId || !context.workspaceId) {
    throw new Error('Task restore requires a bound central project identity');
  }
  const created = now();
  const snapshot = projectSnapshot(projectRoot);
  const task: TaskRecord = {
    schemaVersion: 4,
    id: newTaskId,
    objective: brief.objective,
    status: 'in_progress',
    created,
    updated: created,
    projectRoot,
    projectId: context.projectId,
    workspaceId: context.workspaceId,
    nextAction: brief.nextAction,
    baseline: { branch: snapshot.branch, head: snapshot.head, dirty: snapshot.dirty },
    blockedBy: [],
    acceptance: brief.acceptance.map(({ id, description, verifier }) => ({
      id,
      description,
      ...(verifier === undefined ? {} : { verifier }),
      status: 'pending',
      evidence: [],
    })),
    checkpoints: [],
  };
  const history = brief.checkpoints.length
    ? `\n## Transfer history\n\n${brief.checkpoints
        .map(
          (checkpoint) => `- ${checkpoint.time}: ${checkpoint.summary.replace(/\s+/g, ' ').trim()}`,
        )
        .join('\n')}\n`
    : '';
  const reference = `memory:working/${newTaskId}/progress`;
  return {
    entries: [
      {
        path: taskPath(projectRoot, newTaskId, memoryRoot),
        content: `${JSON.stringify(task, null, 2)}\n`,
      },
      {
        path: join(taskDirectory(projectRoot, newTaskId, memoryRoot), 'progress.md'),
        content: `${progressDocument(task, runtime.owner)}${history}`,
      },
    ],
    core: upsertCoreReference(
      core,
      'Active Work',
      `- in_progress task ${newTaskId} - ${escapeCoreLabel(task.objective.replace(/\s+/g, ' ').trim())}; next: ${escapeCoreLabel(
        task.nextAction.replace(/\s+/g, ' ').trim() || 'continue from task status',
      )}; ${reference}`,
      reference,
      task.updated.slice(0, 10),
    ),
    task,
  };
}

const closedTaskHistoryResource = /^_archive\/\d{4}\/\d{2}\/closed-tasks\/[^/]+\.json$/;

function isTaskTransfer(resource: BackupResourceContent): boolean {
  if (resource.role !== 'transfer-brief') return false;
  try {
    return (JSON.parse(resource.content) as { format?: unknown }).format === 'kyrbis-task-transfer';
  } catch {
    return false;
  }
}

function isHandoffTransfer(resource: BackupResourceContent): boolean {
  if (resource.role !== 'transfer-brief') return false;
  try {
    return (
      (JSON.parse(resource.content) as { format?: unknown }).format === 'kyrbis-handoff-transfer'
    );
  } catch {
    return false;
  }
}

/**
 * Restore the file-based Task work-state into the independent central Task store
 * (`projects/<id>/tasks`), never the schema 2 Memory root (WP1 Task/Backup
 * integration). Active transfer briefs create fresh local Tasks bound to the
 * target identity; closed history is archived beside them; active handoff briefs
 * are re-captured through the schema 2 storage writer after the Tasks exist.
 * Idempotent: an exactly matching existing transfer is left untouched.
 */
export function restoreTaskWorkState(
  runtime: Runtime,
  inspected: InspectedBackup,
  projectRoot: string,
  io: Io,
): { taskIds: string[]; handoffs: number } {
  const context = resolveProjectMemoryContext(runtime, projectRoot);
  if (context.resolution !== 'bound' || !context.projectId) {
    throw new Error('Task restore requires a bound central project identity');
  }
  const taskRoot = centralProjectTaskRoot(runtime, context.projectId);
  initializeTaskStoreSkeleton(runtime, projectRoot, taskRoot);
  const bundleDigest = inspected.manifest.bundleDigest;
  const taskIds: string[] = [];
  const transferBriefs = new Map<string, TaskTransferBrief>();
  const core = readMemoryDocument(join(taskRoot, 'core.md'));

  for (const resource of inspected.resources) {
    if (!isTaskTransfer(resource)) continue;
    const brief = readTransferBrief(resource);
    if (resource.path !== `transfer/${brief.sourceTaskId}.json`) {
      throw new Error(`Restore has conflicts: ${resource.path} (transfer-identity-mismatch)`);
    }
    transferBriefs.set(brief.sourceTaskId, brief);
    const taskId = transferTaskId(bundleDigest, brief.sourceTaskId, brief.objective);
    const targetPath = taskPath(projectRoot, taskId, taskRoot);
    if (existsSync(targetPath)) {
      if (!transferMatchesExisting(projectRoot, taskId, brief, taskRoot)) {
        throw new Error(`Restore has conflicts: ${targetPath} (task-target-conflict)`);
      }
      taskIds.push(taskId);
      continue;
    }
    const restored = transferredTaskEntries(runtime, projectRoot, brief, taskId, core, taskRoot);
    const progressFile = join(taskDirectory(projectRoot, taskId, taskRoot), 'progress.md');
    const progressContent =
      restored.entries[1]?.content ?? progressDocument(restored.task, runtime.owner);
    writeTaskWithProgress(targetPath, restored.task, progressFile, progressContent, io, taskRoot);
    taskIds.push(taskId);
  }

  const closedHistory = inspected.resources.filter((resource) =>
    closedTaskHistoryResource.test(resource.path),
  );
  if (closedHistory.length > 0) {
    withMemoryLock(
      taskRoot,
      () => {
        validateMemoryPreflight(taskRoot, 'task');
        const entries = closedHistory
          .filter((resource) => !existsSync(join(taskRoot, resource.path)))
          .map((resource) => ({ path: join(taskRoot, resource.path), content: resource.content }));
        if (entries.length > 0) writeValidated(taskRoot, entries, io, { rootKind: 'task' });
      },
      [],
      { requireExisting: true },
    );
  }

  let handoffs = 0;
  for (const resource of inspected.resources) {
    if (!isHandoffTransfer(resource)) continue;
    const brief = readHandoffTransferBrief(resource);
    const taskBrief = transferBriefs.get(brief.sourceTaskId);
    if (!taskBrief) {
      throw new Error(`Restore has conflicts: ${resource.path} (handoff-task-transfer-missing)`);
    }
    if (brief.nextAction.trim() !== taskBrief.nextAction.trim()) {
      throw new Error(`Restore has conflicts: ${resource.path} (handoff-task-drift)`);
    }
    const taskId = transferTaskId(bundleDigest, brief.sourceTaskId, taskBrief.objective);
    const readTaskBinding = (id: string) => {
      const task = readTask(projectRoot, id, taskRoot).value;
      return { status: task.status, nextAction: task.nextAction };
    };
    captureHandoffStorage(
      runtime,
      projectRoot,
      restoredHandoffOptions(brief, taskId, bundleDigest),
      io,
      { readTaskBinding },
    );
    handoffs += 1;
  }
  return { taskIds, handoffs };
}
