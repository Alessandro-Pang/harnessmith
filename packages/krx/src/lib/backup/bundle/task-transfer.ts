import type { TaskRecord, TaskVerifier } from '../../../types.js';

/**
 * Task transfer schema 2 (design §3.6.2 / WP7 T07-05). The brief fully carries
 * each criterion's pre-bound verifier and the task's blockedBy list, but never
 * carries acceptance status or evidence: restore creates a fresh local task
 * bound to the target projectId/workspaceId/baseline and re-runs acceptance.
 */
export interface TaskTransferBrief {
  format: 'kyrbis-task-transfer';
  schemaVersion: 2;
  sourceTaskId: string;
  objective: string;
  nextAction: string;
  acceptance: Array<{ id: string; description: string; verifier?: TaskVerifier }>;
  blockedBy: string[];
  checkpoints: Array<{ time: string; summary: string; nextAction?: string }>;
}

interface ClosedTaskHistory extends Omit<TaskTransferBrief, 'format'> {
  format: 'kyrbis-closed-task-history';
  outcome: 'complete' | 'superseded';
  created: string;
  updated: string;
}

function taskBrief(task: TaskRecord): TaskTransferBrief {
  return {
    format: 'kyrbis-task-transfer',
    schemaVersion: 2,
    sourceTaskId: task.id,
    objective: task.objective,
    nextAction: task.nextAction,
    acceptance: task.acceptance.map(({ id, description, verifier }) => ({
      id,
      description,
      ...(verifier === undefined ? {} : { verifier }),
    })),
    blockedBy: [...task.blockedBy],
    checkpoints: task.checkpoints.map(({ time, summary, nextAction }) => ({
      time,
      summary,
      ...(nextAction === undefined ? {} : { nextAction }),
    })),
  };
}

export function taskTransferContent(task: TaskRecord): string {
  return `${JSON.stringify(taskBrief(task), null, 2)}\n`;
}

export function closedTaskHistoryContent(task: TaskRecord): string {
  if (task.status !== 'complete' && task.status !== 'superseded') {
    throw new Error(`Task is not closed history: ${task.id}`);
  }
  const history: ClosedTaskHistory = {
    ...taskBrief(task),
    format: 'kyrbis-closed-task-history',
    outcome: task.status,
    created: task.created,
    updated: task.updated,
  };
  return `${JSON.stringify(history, null, 2)}\n`;
}

export function closedTaskHistoryPath(task: TaskRecord): string {
  const year = task.updated.slice(0, 4);
  const month = task.updated.slice(5, 7);
  return `_archive/${year}/${month}/closed-tasks/${task.id}.json`;
}
