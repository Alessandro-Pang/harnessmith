import { existsSync, readFileSync } from 'node:fs';
import { relative } from 'node:path';
import { listFiles } from '../filesystem/file-discovery.js';
import { toPosixPath } from '../filesystem/posix-path.js';
import { readTask } from '../task/task-store.js';
import type { BackupContentClass, BackupProfile } from './backup-contract.js';
import { isArchivedSensitiveHistoryPath } from './backup-contract.js';
import {
  closedTaskHistoryContent,
  closedTaskHistoryPath,
  taskTransferContent,
} from './task-transfer.js';

export interface SelectedBackupResource {
  path: string;
  role: BackupContentClass;
  content: string;
}

function sensitivePath(path: string): boolean {
  return ['inputs/', 'sessions/', 'evidence/'].some((prefix) => path.startsWith(prefix));
}

export function selectBackupResources(
  projectRoot: string,
  memoryRoot: string,
  profile: BackupProfile,
): SelectedBackupResource[] {
  const resources: SelectedBackupResource[] = [];
  for (const file of listFiles(memoryRoot, {
    maxDepth: 32,
    maxEntries: 10_000,
    maxDurationMs: 10_000,
  })) {
    const path = toPosixPath(relative(memoryRoot, file));
    if (isArchivedSensitiveHistoryPath(path)) {
      if (profile === 'full') {
        resources.push({ path, role: 'sensitive-history', content: readFileSync(file, 'utf8') });
      }
      continue;
    }
    if (path.startsWith('distilled/') && path.endsWith('.md')) {
      resources.push({ path, role: 'durable', content: readFileSync(file, 'utf8') });
    } else if (path.startsWith('_archive/') && path.endsWith('.md')) {
      resources.push({ path, role: 'closed-history', content: readFileSync(file, 'utf8') });
    } else if (profile === 'full' && sensitivePath(path) && path.endsWith('.md')) {
      resources.push({ path, role: 'sensitive-history', content: readFileSync(file, 'utf8') });
    }
  }

  const workingRoot = `${memoryRoot}/working`;
  for (const file of existsSync(workingRoot)
    ? listFiles(workingRoot, {
        maxDepth: 4,
        maxEntries: 2_000,
        maxDurationMs: 10_000,
      })
    : []) {
    if (!file.endsWith('/task.json')) continue;
    const path = toPosixPath(relative(memoryRoot, file));
    const taskId = path.split('/')[1];
    if (!taskId) continue;
    const task = readTask(projectRoot, taskId).value;
    if (task.status === 'complete' || task.status === 'superseded') {
      resources.push({
        path: closedTaskHistoryPath(task),
        role: 'closed-history',
        content: closedTaskHistoryContent(task),
      });
    } else {
      resources.push({
        path: `transfer/${task.id}.json`,
        role: 'transfer-brief',
        content: taskTransferContent(task),
      });
    }
  }
  return resources.sort((left, right) => left.path.localeCompare(right.path));
}
