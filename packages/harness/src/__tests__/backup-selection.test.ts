import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { initTask } from '../commands/task/task.js';
import { exportProjectBackup } from '../lib/backup/bundle/backup-export.js';
import {
  closedTaskHistoryContent,
  closedTaskHistoryPath,
} from '../lib/backup/bundle/task-transfer.js';
import {
  applyProjectBackupRestore,
  planProjectBackupRestore,
} from '../lib/backup/restore/backup-restore.js';
import { updateFrontmatter } from '../lib/contract/frontmatter.js';
import { calendarDate } from '../lib/filesystem/calendar-date.js';
import { removeCoreReference } from '../lib/memory/core/memory-core.js';
import { resolveMemoryRoot } from '../lib/memory/core/memory-path.js';
import { readTask, taskDirectory, taskPath } from '../lib/task/task-store.js';
import { harnessRuntime } from './helpers/harness.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'harnessmith-backup-selection-'));
  roots.push(root);
  const runtime = harnessRuntime(root);
  const projectRoot = join(root, 'source-project');
  mkdirSync(projectRoot, { recursive: true });
  return { root, runtime, projectRoot };
}

function closeSourceTask(projectRoot: string, runtime: ReturnType<typeof harnessRuntime>): string {
  initTask(runtime, {
    project: projectRoot,
    id: 'closed-source-task',
    objective: 'Archive closed task history',
    acceptance: ['Keep closed history exportable'],
    nextAction: 'Archive the completed task',
  });
  const memoryRoot = resolveMemoryRoot(runtime, projectRoot);
  const completed = readTask(projectRoot, 'closed-source-task', memoryRoot).value;
  completed.status = 'complete';
  for (const criterion of completed.acceptance) criterion.status = 'passed';
  writeFileSync(
    taskPath(projectRoot, 'closed-source-task', memoryRoot),
    `${JSON.stringify(completed, null, 2)}\n`,
  );
  const progressPath = join(
    taskDirectory(projectRoot, 'closed-source-task', memoryRoot),
    'progress.md',
  );
  writeFileSync(
    progressPath,
    updateFrontmatter(readFileSync(progressPath, 'utf8'), { status: 'complete' }),
  );
  const corePath = join(memoryRoot, 'core.md');
  writeFileSync(
    corePath,
    removeCoreReference(
      readFileSync(corePath, 'utf8'),
      'Active Work',
      'memory:working/closed-source-task/progress',
      calendarDate(runtime),
    ),
  );
  return closedTaskHistoryPath(completed);
}

test('selection keeps archived closed-task JSON history across a second export', () => {
  const { root, runtime, projectRoot } = fixture();
  const historyPath = closeSourceTask(projectRoot, runtime);
  const bundleRoot = join(root, 'bundle');
  const first = exportProjectBackup({ runtime, projectRoot, output: bundleRoot });
  const historyResource = first.resources.find((resource) => resource.path === historyPath);
  expect(historyResource?.role).toBe('closed-history');

  const targetRoot = join(root, 'target-project');
  mkdirSync(targetRoot, { recursive: true });
  const targetRuntime = harnessRuntime(join(root, 'target-home'));
  const proposal = planProjectBackupRestore({
    runtime: targetRuntime,
    bundleRoot,
    projectRoot: targetRoot,
  });
  applyProjectBackupRestore({
    runtime: targetRuntime,
    bundleRoot,
    projectRoot: targetRoot,
    proposalId: proposal.proposalId,
  });
  const restoredHistory = join(
    resolveMemoryRoot(targetRuntime, targetRoot),
    ...historyPath.split('/'),
  );
  expect(existsSync(restoredHistory)).toBe(true);

  const second = exportProjectBackup({
    runtime: targetRuntime,
    projectRoot: targetRoot,
    output: join(root, 'second-bundle'),
  });
  const retained = second.resources.find((resource) => resource.path === historyPath);
  expect(retained?.role).toBe('closed-history');
  expect(
    readFileSync(join(root, 'second-bundle', 'resources', ...historyPath.split('/')), 'utf8'),
  ).toBe(readFileSync(restoredHistory, 'utf8'));
});

test('selection includes closed-task JSON history that only exists on disk', () => {
  const { root, runtime, projectRoot } = fixture();
  initTask(runtime, {
    project: projectRoot,
    id: 'closed-source-task',
    objective: 'Archive closed task history',
    acceptance: ['Keep closed history exportable'],
    nextAction: 'Archive the completed task',
  });
  const memoryRoot = resolveMemoryRoot(runtime, projectRoot);
  const task = readTask(projectRoot, 'closed-source-task', memoryRoot).value;
  task.status = 'superseded';
  const historyPath = closedTaskHistoryPath(task);
  const archiveFile = join(memoryRoot, ...historyPath.split('/'));
  mkdirSync(join(archiveFile, '..'), { recursive: true });
  writeFileSync(archiveFile, closedTaskHistoryContent(task));

  const manifest = exportProjectBackup({
    runtime,
    projectRoot,
    output: join(root, 'bundle'),
  });
  const resource = manifest.resources.find((entry) => entry.path === historyPath);
  expect(resource?.role).toBe('closed-history');
  expect(readFileSync(join(root, 'bundle', 'resources', ...historyPath.split('/')), 'utf8')).toBe(
    closedTaskHistoryContent(task),
  );
});

test('a closed working task and its archived JSON copy export as one resource', () => {
  const { root, runtime, projectRoot } = fixture();
  const historyPath = closeSourceTask(projectRoot, runtime);
  const memoryRoot = resolveMemoryRoot(runtime, projectRoot);
  const task = readTask(projectRoot, 'closed-source-task', memoryRoot).value;
  const archiveFile = join(memoryRoot, ...historyPath.split('/'));
  mkdirSync(join(archiveFile, '..'), { recursive: true });
  writeFileSync(archiveFile, closedTaskHistoryContent(task));

  const manifest = exportProjectBackup({
    runtime,
    projectRoot,
    output: join(root, 'bundle'),
  });
  expect(manifest.resources.filter((resource) => resource.path === historyPath)).toHaveLength(1);
});
