import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { TaskRecord } from '../../types.js';
import { readBoundedRegularFile } from '../filesystem/bounded-file.js';
import { sameCanonicalPath } from '../filesystem/safe-path.js';
import { sha256Text } from '../filesystem/sha256.js';
import type { ProjectBinding } from '../memory/project-registry-files.js';
import { normalizeTaskRecord } from '../task/task-record.js';
import { withTaskLock } from '../task/task-store.js';
import { type MigrationEntry, migrationEntries, migrationEntryPath } from './migration-entries.js';
import { projectSnapshot } from './project.js';

/**
 * Rebases only Tasks owned by `oldRoot`. Legacy evidence is first frozen
 * through normalizeTaskRecord so original cwd/recordedAt never leak into the
 * rebased ledger. Foreign-checkout Tasks (central stores) stay byte-identical.
 */
export function rebasedEntries(
  memoryRoot: string,
  oldRoot: string,
  newRoot: string,
  preserveForeign: boolean,
): MigrationEntry[] {
  const baseline = projectSnapshot(newRoot);
  const now = new Date().toISOString();
  return migrationEntries(memoryRoot).map((entry) => {
    if (!/^working\/[^/]+\/task\.json$/.test(entry.path)) return entry;
    const task = normalizeTaskRecord(
      JSON.parse(entry.content),
      migrationEntryPath(memoryRoot, entry.path),
    );
    if (sameCanonicalPath(task.projectRoot, newRoot)) return entry;
    if (!sameCanonicalPath(task.projectRoot, oldRoot)) {
      if (preserveForeign) return entry;
      throw new Error('Task checkout identity does not match move');
    }
    const next: TaskRecord = {
      ...task,
      projectRoot: newRoot,
      updated: now,
      baseline: { branch: baseline.branch, head: baseline.head, dirty: baseline.dirty },
    };
    if (!['complete', 'superseded'].includes(task.status)) {
      next.acceptance = task.acceptance.map((criterion) => ({
        ...criterion,
        status: criterion.status === 'passed' ? 'inconclusive' : criterion.status,
      }));
    }
    const content = `${JSON.stringify(next, null, 2)}\n`;
    return { ...entry, content, sha256: sha256Text(content) };
  });
}

export function moveTaskIds(memoryRoot: string, oldRoot?: string): string[] {
  const working = join(memoryRoot, 'working');
  if (!existsSync(working)) return [];
  return readdirSync(working, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .filter((id) => {
      if (!oldRoot) return true;
      const taskFile = join(working, id, 'task.json');
      if (!existsSync(taskFile)) return true;
      try {
        const task = JSON.parse(
          readBoundedRegularFile(taskFile, { maxBytes: 2 * 1024 * 1024, subject: 'Task ledger' })
            .content,
        ) as { projectRoot?: unknown };
        return typeof task.projectRoot !== 'string' || sameCanonicalPath(task.projectRoot, oldRoot);
      } catch {
        return true;
      }
    })
    .sort();
}

export function withMoveTaskLocks<T>(
  projectRoot: string,
  memoryRoot: string,
  taskIds: string[],
  operation: () => T,
): T {
  const [taskId, ...remaining] = taskIds;
  if (!taskId) return operation();
  return withTaskLock(
    projectRoot,
    taskId,
    () => withMoveTaskLocks(projectRoot, memoryRoot, remaining, operation),
    { memoryRoot },
  );
}

export function movedBinding(binding: ProjectBinding, newRoot: string): ProjectBinding {
  return {
    ...binding,
    workspaceId: `ws_${randomUUID()}`,
    projectRoot: newRoot,
    createdAt: new Date().toISOString(),
  };
}
