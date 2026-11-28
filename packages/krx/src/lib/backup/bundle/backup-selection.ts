import { existsSync, readFileSync } from 'node:fs';
import { relative } from 'node:path';
import type { TaskRecord } from '../../../types.js';
import { parseFrontmatter } from '../../contract/frontmatter.js';
import { listFiles } from '../../filesystem/file-discovery.js';
import { toPosixPath } from '../../filesystem/posix-path.js';
import { readTask, taskBelongsToCheckout } from '../../task/task-store.js';
import type { BackupContentClass, BackupProfile } from './backup-contract.js';
import { isArchivedSensitiveHistoryPath } from './backup-contract.js';
import {
  handoffTransferContent,
  handoffTransferPath,
  parseActiveHandoffTransfer,
} from './handoff-transfer.js';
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

const closedTaskHistoryFilePattern = /^_archive\/\d{4}\/\d{2}\/closed-tasks\/[^/]+\.json$/;

function collectWorkingTasks(projectRoot: string, memoryRoot: string): Map<string, TaskRecord> {
  const workingRoot = `${memoryRoot}/working`;
  const tasks = new Map<string, TaskRecord>();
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
    // Foreign-checkout Tasks sharing the central root are not this export's.
    if (!taskBelongsToCheckout(projectRoot, taskId, memoryRoot)) continue;
    tasks.set(taskId, readTask(projectRoot, taskId, memoryRoot).value);
  }
  return tasks;
}

function handoffBriefResource(
  path: string,
  content: string,
  tasks: Map<string, TaskRecord>,
): SelectedBackupResource {
  const brief = parseActiveHandoffTransfer(path, content);
  const task = tasks.get(brief.sourceTaskId);
  if (!task) {
    throw new Error(`Active handoff references unknown task: ${path} (${brief.sourceTaskId})`);
  }
  if (task.status === 'complete' || task.status === 'superseded') {
    throw new Error(`Active handoff references closed task: ${path} (${task.id})`);
  }
  if (brief.nextAction.trim() !== task.nextAction.trim()) {
    throw new Error(`Active handoff next action does not match task ${task.id}: ${path}`);
  }
  return {
    path: handoffTransferPath(path),
    role: 'transfer-brief',
    content: handoffTransferContent(brief),
  };
}

function selectSessionResources(
  path: string,
  file: string,
  profile: BackupProfile,
  tasks: Map<string, TaskRecord>,
): SelectedBackupResource[] {
  const content = readFileSync(file, 'utf8');
  const resources: SelectedBackupResource[] = [];
  const metadata = parseFrontmatter(content);
  const status = metadata.get('status');
  if (metadata.get('type') === 'session-handoff' && (status === 'active' || status === 'blocked')) {
    resources.push(handoffBriefResource(path, content, tasks));
  }
  if (profile === 'full') {
    resources.push({ path, role: 'sensitive-history', content });
  }
  return resources;
}

function selectMemoryFileResource(
  path: string,
  file: string,
  profile: BackupProfile,
): SelectedBackupResource | undefined {
  if (isArchivedSensitiveHistoryPath(path)) {
    return profile === 'full'
      ? { path, role: 'sensitive-history', content: readFileSync(file, 'utf8') }
      : undefined;
  }
  if (path.startsWith('distilled/') && path.endsWith('.md')) {
    return { path, role: 'durable', content: readFileSync(file, 'utf8') };
  }
  if (path.startsWith('_archive/') && path.endsWith('.md')) {
    return { path, role: 'closed-history', content: readFileSync(file, 'utf8') };
  }
  if (closedTaskHistoryFilePattern.test(path)) {
    return { path, role: 'closed-history', content: readFileSync(file, 'utf8') };
  }
  if (profile === 'full' && sensitivePath(path) && path.endsWith('.md')) {
    return { path, role: 'sensitive-history', content: readFileSync(file, 'utf8') };
  }
  return undefined;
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

export function selectBackupResources(
  projectRoot: string,
  memoryRoot: string,
  profile: BackupProfile,
): SelectedBackupResource[] {
  const resources: SelectedBackupResource[] = [];
  const selectedPaths = new Set<string>();
  const push = (resource: SelectedBackupResource): void => {
    if (selectedPaths.has(resource.path)) return;
    selectedPaths.add(resource.path);
    resources.push(resource);
  };
  const tasks = collectWorkingTasks(projectRoot, memoryRoot);
  for (const file of listFiles(memoryRoot, {
    maxDepth: 32,
    maxEntries: 10_000,
    maxDurationMs: 10_000,
  })) {
    const path = toPosixPath(relative(memoryRoot, file));
    if (path.startsWith('sessions/') && path.endsWith('.md')) {
      for (const resource of selectSessionResources(path, file, profile, tasks)) push(resource);
      continue;
    }
    const resource = selectMemoryFileResource(path, file, profile);
    if (resource) push(resource);
  }
  for (const task of tasks.values()) {
    push(taskHistoryOrTransferResource(task));
  }
  return resources.sort((left, right) => left.path.localeCompare(right.path));
}
