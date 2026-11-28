import type { TaskRecord } from '../../../types.js';

export interface TaskTransferBrief {
  format: 'harnessmith-task-transfer';
  schemaVersion: 1;
  sourceTaskId: string;
  objective: string;
  nextAction: string;
  acceptance: Array<{ id: string; description: string }>;
  checkpoints: Array<{ time: string; summary: string; nextAction?: string }>;
}

interface ClosedTaskHistory extends Omit<TaskTransferBrief, 'format'> {
  format: 'harnessmith-closed-task-history';
  outcome: 'complete' | 'superseded';
  created: string;
  updated: string;
}

function taskBrief(task: TaskRecord): TaskTransferBrief {
  return {
    format: 'harnessmith-task-transfer',
    schemaVersion: 1,
    sourceTaskId: task.id,
    objective: task.objective,
    nextAction: task.nextAction,
    acceptance: task.acceptance.map(({ id, description }) => ({ id, description })),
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
    format: 'harnessmith-closed-task-history',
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
