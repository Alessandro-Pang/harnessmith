import { createHash } from 'node:crypto';
import { join } from 'node:path';
import type { Runtime, TaskRecord } from '../../../types.js';
import { toSlug } from '../../contract/slug.js';
import { escapeCoreLabel, upsertCoreReference } from '../../memory/core/memory-core.js';
import { assertPortableTaskId, now, progressDocument } from '../../task/task-model.js';
import { readTask, taskDirectory, taskPath } from '../../task/task-store.js';
import { projectSnapshot } from '../../workspace/project-snapshot.js';
import type { BackupResourceContent } from '../bundle/backup-contract.js';
import type { TaskTransferBrief } from '../bundle/task-transfer.js';

const briefKeys = new Set([
  'format',
  'schemaVersion',
  'sourceTaskId',
  'objective',
  'nextAction',
  'acceptance',
  'checkpoints',
]);

function exactKeys(value: Record<string, unknown>, allowed: Set<string>): boolean {
  return Object.keys(value).every((key) => allowed.has(key));
}

export function readTransferBrief(resource: BackupResourceContent): TaskTransferBrief {
  const value = JSON.parse(resource.content) as Record<string, unknown>;
  if (
    value.format !== 'harnessmith-task-transfer' ||
    value.schemaVersion !== 1 ||
    !exactKeys(value, briefKeys) ||
    typeof value.sourceTaskId !== 'string' ||
    typeof value.objective !== 'string' ||
    !value.objective.trim() ||
    typeof value.nextAction !== 'string' ||
    !Array.isArray(value.acceptance) ||
    value.acceptance.length === 0 ||
    !Array.isArray(value.checkpoints)
  ) {
    throw new Error(`Invalid task transfer brief: ${resource.path}`);
  }
  assertPortableTaskId(value.sourceTaskId);
  const criterionIds = new Set<string>();
  const acceptance = value.acceptance.map((candidate) => {
    if (typeof candidate !== 'object' || candidate === null) {
      throw new Error(`Invalid transfer acceptance: ${resource.path}`);
    }
    const item = candidate as Record<string, unknown>;
    if (
      !exactKeys(item, new Set(['id', 'description'])) ||
      typeof item.id !== 'string' ||
      !item.id ||
      criterionIds.has(item.id) ||
      typeof item.description !== 'string' ||
      !item.description.trim()
    ) {
      throw new Error(`Invalid transfer acceptance: ${resource.path}`);
    }
    criterionIds.add(item.id);
    return { id: item.id, description: item.description };
  });
  const checkpoints = value.checkpoints.map((candidate) => {
    if (typeof candidate !== 'object' || candidate === null) {
      throw new Error(`Invalid transfer checkpoint: ${resource.path}`);
    }
    const item = candidate as Record<string, unknown>;
    if (
      !exactKeys(item, new Set(['time', 'summary', 'nextAction'])) ||
      typeof item.time !== 'string' ||
      typeof item.summary !== 'string' ||
      (item.nextAction !== undefined && typeof item.nextAction !== 'string')
    ) {
      throw new Error(`Invalid transfer checkpoint: ${resource.path}`);
    }
    return {
      time: item.time,
      summary: item.summary,
      ...(typeof item.nextAction === 'string' ? { nextAction: item.nextAction } : {}),
    };
  });
  return {
    format: 'harnessmith-task-transfer',
    schemaVersion: 1,
    sourceTaskId: value.sourceTaskId,
    objective: value.objective,
    nextAction: value.nextAction,
    acceptance,
    checkpoints,
  };
}

export function transferTaskId(
  bundleDigest: string,
  sourceTaskId: string,
  objective: string,
): string {
  const digest = createHash('sha256').update(`${bundleDigest}\0${sourceTaskId}`).digest('hex');
  const slug = toSlug(objective, { fallback: 'task', normalize: false, localeLowercase: true });
  const id = `transfer-${digest.slice(0, 12)}-${slug}`;
  assertPortableTaskId(id);
  return id;
}

export function transferMatchesExisting(
  projectRoot: string,
  newTaskId: string,
  brief: TaskTransferBrief,
  memoryRoot: string,
): boolean {
  const task = readTask(projectRoot, newTaskId, memoryRoot).value;
  return (
    task.status === 'in_progress' &&
    task.checkpoints.length === 0 &&
    task.objective === brief.objective &&
    task.nextAction === brief.nextAction &&
    task.acceptance.length === brief.acceptance.length &&
    task.acceptance.every(
      (criterion, index) =>
        criterion.status === 'pending' &&
        criterion.evidence.length === 0 &&
        criterion.id === brief.acceptance[index]?.id &&
        criterion.description === brief.acceptance[index]?.description,
    )
  );
}

export function transferredTaskEntries(
  runtime: Runtime,
  projectRoot: string,
  brief: TaskTransferBrief,
  newTaskId: string,
  core: string,
  memoryRoot: string,
): { entries: Array<{ path: string; content: string }>; core: string; task: TaskRecord } {
  const created = now();
  const snapshot = projectSnapshot(projectRoot);
  const task: TaskRecord = {
    schemaVersion: 3,
    id: newTaskId,
    objective: brief.objective,
    status: 'in_progress',
    created,
    updated: created,
    projectRoot,
    nextAction: brief.nextAction,
    baseline: { branch: snapshot.branch, head: snapshot.head, dirty: snapshot.dirty },
    acceptance: brief.acceptance.map(({ id, description }) => ({
      id,
      description,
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
