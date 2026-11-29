import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { sameCanonicalPath } from '@kyrbis/shared/filesystem/path';
import { sha256Prefixed as sha256Text } from '@kyrbis/shared/text/sha256';
import type { TaskRecord } from '../../types.js';
import { readBoundedRegularFile } from '../filesystem/bounded-file.js';
import type { ProjectBinding } from '../memory/project/project-registry-files.js';
import { normalizeTaskRecord } from '../task/task-record.js';
import { withTaskLock } from '../task/task-store.js';
import { projectSnapshot } from '../workspace/project-snapshot.js';
import { type MemoryTreeEntry, memoryEntryPath, memoryTreeEntries } from './memory-entries.js';

/**
 * Rebases only Tasks owned by `oldRoot`'s workspace. Ledgers are validated as
 * schemaVersion 4 through normalizeTaskRecord; the rebound workspaceId and new
 * baseline invalidate older proofs by design (evidence keeps its original
 * cwd/workspaceId/recordedAt bindings, so old `passed` becomes inconclusive).
 * Foreign-checkout Tasks (central stores) stay byte-identical.
 */
export function rebasedEntries(
  memoryRoot: string,
  oldRoot: string,
  newRoot: string,
  preserveForeign: boolean,
  workspace: { oldWorkspaceId: string; newWorkspaceId: string },
): MemoryTreeEntry[] {
  const baseline = projectSnapshot(newRoot);
  const now = new Date().toISOString();
  return memoryTreeEntries(memoryRoot).map((entry) => {
    if (!/^working\/[^/]+\/task\.json$/.test(entry.path)) return entry;
    const task = normalizeTaskRecord(
      JSON.parse(entry.content),
      memoryEntryPath(memoryRoot, entry.path),
    );
    if (sameCanonicalPath(task.projectRoot, newRoot)) return entry;
    if (!sameCanonicalPath(task.projectRoot, oldRoot)) {
      if (preserveForeign) return entry;
      throw new Error('Task checkout identity does not match move');
    }
    if (task.workspaceId !== workspace.oldWorkspaceId) {
      throw new Error('Task workspace identity does not match move');
    }
    const next: TaskRecord = {
      ...task,
      projectRoot: newRoot,
      workspaceId: workspace.newWorkspaceId,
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
