import { existsSync } from 'node:fs';
import { relative } from 'node:path';
import type { TaskRecord } from '../../../types.js';
import { listFiles } from '../../filesystem/file-discovery.js';
import { toPosixPath } from '../../filesystem/posix-path.js';
import { readTask, taskBelongsToCheckout } from '../../task/task-store.js';
import type { SelectedBackupResource } from './backup-selection.js';
import {
  type HandoffTransferBrief,
  handoffTransferContent,
  handoffTransferPath,
} from './handoff-transfer.js';
import {
  closedTaskHistoryContent,
  closedTaskHistoryPath,
  taskTransferContent,
} from './task-transfer.js';

/**
 * Tasks live in the independent central Task store (`projects/<id>/tasks`),
 * never in the schema 2 Memory root's `working/` directory (design §4.4, WP1
 * Task/Backup integration). `taskRoot` is `centralProjectTaskRoot`.
 */
function collectWorkingTasks(projectRoot: string, taskRoot: string): Map<string, TaskRecord> {
  const workingRoot = `${taskRoot}/working`;
  const tasks = new Map<string, TaskRecord>();
  for (const file of existsSync(workingRoot)
    ? listFiles(workingRoot, { maxDepth: 4, maxEntries: 2_000, maxDurationMs: 10_000 })
    : []) {
    if (!file.endsWith('/task.json')) continue;
    const path = toPosixPath(relative(taskRoot, file));
    const taskId = path.split('/')[1];
    if (!taskId) continue;
    // Foreign-checkout Tasks sharing the central root are not this export's.
    if (!taskBelongsToCheckout(projectRoot, taskId, taskRoot)) continue;
    tasks.set(taskId, readTask(projectRoot, taskId, taskRoot).value);
  }
  return tasks;
}

function handoffBriefResource(
  brief: HandoffTransferBrief,
  tasks: Map<string, TaskRecord>,
): SelectedBackupResource {
  const task = tasks.get(brief.sourceTaskId);
  if (!task) {
    throw new Error(
      `Active handoff references unknown task: ${brief.sourcePath} (${brief.sourceTaskId})`,
    );
  }
  if (task.status === 'complete' || task.status === 'superseded') {
    throw new Error(`Active handoff references closed task: ${brief.sourcePath} (${task.id})`);
  }
  if (brief.nextAction.trim() !== task.nextAction.trim()) {
    throw new Error(
      `Active handoff next action does not match task ${task.id}: ${brief.sourcePath}`,
    );
  }
  return {
    path: handoffTransferPath(brief.sourcePath),
    role: 'transfer-brief',
    content: handoffTransferContent(brief),
  };
}

function taskHistoryOrTransferResource(task: TaskRecord): SelectedBackupResource {
  if (task.status === 'complete' || task.status === 'superseded') {
    return {
      path: closedTaskHistoryPath(task),
      role: 'closed-history',
      content: closedTaskHistoryContent(task),
    };
  }
  return {
    path: `transfer/${task.id}.json`,
    role: 'transfer-brief',
    content: taskTransferContent(task),
  };
}

/**
 * File-based work-state transfer selection (Task v4 / active handoff briefs).
 * Tasks are read from the central Task root; active schema 2 handoff briefs are
 * supplied by the caller from the managed store. Sensitive history is never
 * exported from raw files: it only travels as schema 2 metadata/body pairs
 * selected from the managed SQLite store. Legacy Memory metadata is never read.
 */
export function selectWorkStateResources(
  projectRoot: string,
  taskRoot: string,
  handoffBriefs: readonly HandoffTransferBrief[] = [],
): SelectedBackupResource[] {
  const resources: SelectedBackupResource[] = [];
  const selectedPaths = new Set<string>();
  const push = (resource: SelectedBackupResource): void => {
    if (selectedPaths.has(resource.path)) return;
    selectedPaths.add(resource.path);
    resources.push(resource);
  };
  const tasks = collectWorkingTasks(projectRoot, taskRoot);
  for (const brief of handoffBriefs) push(handoffBriefResource(brief, tasks));
  for (const task of tasks.values()) push(taskHistoryOrTransferResource(task));
  return resources.sort((left, right) => left.path.localeCompare(right.path));
}
