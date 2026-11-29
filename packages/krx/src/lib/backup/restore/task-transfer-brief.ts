import { createHash } from 'node:crypto';
import { UnsupportedSchemaError } from '@kyrbis/shared/errors/unsupported-schema';
import type { TaskVerifier } from '../../../types.js';
import { toSlug } from '../../contract/slug.js';
import { assertPortableTaskId } from '../../task/task-model.js';
import { readTask } from '../../task/task-store.js';
import { parseVerifier, verifiersEqual } from '../../task/task-verifier.js';
import type { BackupResourceContent } from '../bundle/backup-contract.js';
import type { TaskTransferBrief } from '../bundle/task-transfer.js';

/** Strict schema 2 transfer-brief reader and deterministic transfer identity. */
const briefKeys = new Set([
  'format',
  'schemaVersion',
  'sourceTaskId',
  'objective',
  'nextAction',
  'acceptance',
  'blockedBy',
  'checkpoints',
]);

function exactKeys(value: Record<string, unknown>, allowed: Set<string>): boolean {
  return Object.keys(value).every((key) => allowed.has(key));
}

export function readTransferBrief(resource: BackupResourceContent): TaskTransferBrief {
  const value = JSON.parse(resource.content) as Record<string, unknown>;
  if (value.format !== 'kyrbis-task-transfer') {
    throw new Error(`Invalid task transfer brief: ${resource.path}`);
  }
  if (value.schemaVersion !== 2) {
    throw new UnsupportedSchemaError(
      'Task transfer brief',
      value.schemaVersion,
      2,
      'Keep the old bundle untouched; re-export the task with the current schema 2 transfer writer.',
    );
  }
  if (
    !exactKeys(value, briefKeys) ||
    typeof value.sourceTaskId !== 'string' ||
    typeof value.objective !== 'string' ||
    !value.objective.trim() ||
    typeof value.nextAction !== 'string' ||
    !Array.isArray(value.acceptance) ||
    value.acceptance.length === 0 ||
    !Array.isArray(value.blockedBy) ||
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
      !exactKeys(item, new Set(['id', 'description', 'verifier'])) ||
      typeof item.id !== 'string' ||
      !item.id ||
      criterionIds.has(item.id) ||
      typeof item.description !== 'string' ||
      !item.description.trim()
    ) {
      throw new Error(`Invalid transfer acceptance: ${resource.path}`);
    }
    criterionIds.add(item.id);
    let verifier: TaskVerifier | undefined;
    if (item.verifier !== undefined) {
      try {
        verifier = parseVerifier(item.verifier);
      } catch {
        throw new Error(`Invalid transfer acceptance verifier: ${resource.path}`);
      }
    }
    return {
      id: item.id,
      description: item.description,
      ...(verifier === undefined ? {} : { verifier }),
    };
  });
  const blockedBy: string[] = [];
  for (const candidate of value.blockedBy) {
    if (typeof candidate !== 'string' || !candidate || candidate === value.sourceTaskId) {
      throw new Error(`Invalid transfer blockedBy: ${resource.path}`);
    }
    assertPortableTaskId(candidate);
    if (blockedBy.includes(candidate)) {
      throw new Error(`Invalid transfer blockedBy: ${resource.path}`);
    }
    blockedBy.push(candidate);
  }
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
    format: 'kyrbis-task-transfer',
    schemaVersion: 2,
    sourceTaskId: value.sourceTaskId,
    objective: value.objective,
    nextAction: value.nextAction,
    acceptance,
    blockedBy,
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
    task.blockedBy.length === 0 &&
    task.objective === brief.objective &&
    task.nextAction === brief.nextAction &&
    task.acceptance.length === brief.acceptance.length &&
    task.acceptance.every(
      (criterion, index) =>
        criterion.status === 'pending' &&
        criterion.evidence.length === 0 &&
        criterion.id === brief.acceptance[index]?.id &&
        criterion.description === brief.acceptance[index]?.description &&
        (criterion.verifier === undefined
          ? brief.acceptance[index]?.verifier === undefined
          : verifiersEqual(criterion.verifier, brief.acceptance[index]?.verifier)),
    )
  );
}
