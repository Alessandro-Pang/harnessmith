import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import type { Io, ProjectSnapshot, TaskRecord } from '../../types.js';
import { errorMessage } from '../../types.js';
import { escapeCoreLabel } from '../contract/core-label.js';
import { assertTaskId } from '../contract/task-identity.js';
import { parseFrontmatter } from '../documentation/frontmatter.js';
import { readBoundedRegularFile } from '../filesystem/bounded-file.js';
import { withExclusiveDirectoryLock } from '../filesystem/exclusive-lock.js';
import {
  assertSafePath,
  canonicalPath,
  sameCanonicalPath,
  sameExistingPath,
} from '../filesystem/safe-path.js';
import { removeCoreReference, upsertCoreReference } from '../memory/memory-core.js';
import { withMemoryLock } from '../memory/memory-lock.js';
import { maximumMemoryDocumentBytes, readMemoryDocument } from '../memory/memory-path.js';
import { validateMemoryPreflight } from '../memory/memory-preflight.js';
import { writeValidated } from '../memory/memory-write.js';
import { projectSnapshot, resolveProjectRoot } from '../memory/project-snapshot.js';
import {
  assertNoHighConfidenceSecret,
  assertNoHighConfidenceSecretInValue,
  containsHighConfidenceSecret,
} from '../security/secret-hygiene.js';
import { normalizeTaskRecord } from './task-record.js';

export function projectRoot(input: string): string {
  return resolveProjectRoot(input);
}

/**
 * Task state lives under the resolved project memory root. Without an explicit
 * memoryRoot the legacy `<project>/.agent-docs` layout is preserved; callers
 * with a ProjectMemoryContext pass `context.memoryRoot` so ledger, progress,
 * and core stay in one transaction root. `root` always remains the checkout.
 */
function taskMemoryRoot(root: string, memoryRoot?: string): string {
  return memoryRoot === undefined ? join(root, '.agent-docs') : memoryRoot;
}

export function taskDirectory(root: string, id: string, memoryRoot?: string): string {
  assertTaskId(id);
  assertNoHighConfidenceSecret([id], 'Task id');
  const working = resolve(taskMemoryRoot(root, memoryRoot), 'working');
  const directory = resolve(working, id);
  if (!directory.startsWith(`${working}${sep}`))
    throw new Error(`Task escapes working root: ${id}`);
  assertSafePath(memoryRoot === undefined ? root : memoryRoot, directory);
  return directory;
}

export function taskPath(root: string, id: string, memoryRoot?: string): string {
  return join(taskDirectory(root, id, memoryRoot), 'task.json');
}

function readTaskArtifact(root: string, path: string, subject: string): string {
  try {
    assertSafePath(root, path);
    const content = readBoundedRegularFile(path, {
      maxBytes: maximumMemoryDocumentBytes,
      subject,
    }).content;
    assertNoHighConfidenceSecret([content], subject);
    return content;
  } catch (error) {
    const message = errorMessage(error);
    if (containsHighConfidenceSecret(message)) {
      throw new Error(`${subject} read failed: diagnostic redacted`);
    }
    throw error;
  }
}

export function readTaskProgress(root: string, path: string, memoryRoot?: string): string {
  return readTaskArtifact(memoryRoot ?? root, path, 'Task progress');
}

export function withTaskLock<T>(
  root: string,
  id: string,
  operation: () => T,
  { create = false, memoryRoot }: { create?: boolean; memoryRoot?: string | undefined } = {},
): T {
  const directory = taskDirectory(root, id, memoryRoot);
  if (!create && !existsSync(directory)) throw new Error(`Task does not exist: ${id}`);
  if (create) mkdirSync(directory, { recursive: true });
  return withExclusiveDirectoryLock(directory, `Task ${id}`, operation);
}

export function readTask(
  root: string,
  id: string,
  memoryRoot?: string,
): { path: string; value: TaskRecord; snapshot: ProjectSnapshot } {
  const path = taskPath(root, id, memoryRoot);
  const safeRoot = memoryRoot ?? root;
  assertSafePath(safeRoot, path);
  if (!existsSync(path)) throw new Error(`Task does not exist: ${id}`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(readTaskArtifact(safeRoot, path, 'Task ledger'));
  } catch (error) {
    const message = errorMessage(error);
    if (!message.startsWith('Task ledger') && !/symbolic link|exceeds .* bytes/i.test(message)) {
      throw new Error('Invalid task JSON');
    }
    throw error;
  }
  assertNoHighConfidenceSecretInValue(parsed, 'Task ledger');
  const value = normalizeTaskRecord(parsed, path);
  const activeRoot = canonicalPath(root);
  if (!sameExistingPath(value.projectRoot, activeRoot)) {
    throw new Error(
      `Invalid task schema ${path}: projectRoot ${value.projectRoot} does not match ${root}`,
    );
  }
  value.projectRoot = activeRoot;
  return { path, value, snapshot: projectSnapshot(activeRoot) };
}

const maximumTaskRecordBytes = 1024 * 1024;

export function writeTask(
  path: string,
  task: TaskRecord,
  io: Io = console,
  memoryRoot?: string,
): void {
  normalizeTaskRecord(task, path);
  assertNoHighConfidenceSecretInValue(task, 'Task ledger');
  const canonicalTaskPath = taskPath(task.projectRoot, task.id, memoryRoot);
  if (!sameCanonicalPath(path, canonicalTaskPath)) {
    throw new Error(`Task ledger must use its canonical path: ${canonicalTaskPath}`);
  }
  const content = `${JSON.stringify(task, null, 2)}\n`;
  if (Buffer.byteLength(content) > maximumTaskRecordBytes) {
    throw new Error(`Task ledger byte budget exceeded: ${maximumTaskRecordBytes}`);
  }
  const effectiveMemoryRoot = taskMemoryRoot(task.projectRoot, memoryRoot);
  withMemoryLock(effectiveMemoryRoot, () => {
    assertSafePath(memoryRoot ?? task.projectRoot, path);
    validateMemoryPreflight(effectiveMemoryRoot, 'project');
    writeValidated(effectiveMemoryRoot, [{ path, content }], io, { rootKind: 'project' });
  });
}

export function writeTaskWithProgress(
  taskFile: string,
  task: TaskRecord,
  progressFile: string,
  progress: string,
  io: Io = console,
  memoryRoot?: string,
): void {
  normalizeTaskRecord(task, taskFile);
  assertNoHighConfidenceSecretInValue(task, 'Task ledger');
  assertNoHighConfidenceSecret([progress], 'Task progress');
  const canonicalTaskFile = taskPath(task.projectRoot, task.id, memoryRoot);
  const canonicalProgressFile = join(
    taskDirectory(task.projectRoot, task.id, memoryRoot),
    'progress.md',
  );
  if (!sameCanonicalPath(taskFile, canonicalTaskFile)) {
    throw new Error(`Task ledger must use its canonical path: ${canonicalTaskFile}`);
  }
  if (!sameCanonicalPath(progressFile, canonicalProgressFile)) {
    throw new Error(`Task progress must use its canonical path: ${canonicalProgressFile}`);
  }
  const taskContent = `${JSON.stringify(task, null, 2)}\n`;
  if (Buffer.byteLength(taskContent) > maximumTaskRecordBytes) {
    throw new Error(`Task ledger byte budget exceeded: ${maximumTaskRecordBytes}`);
  }
  if (Buffer.byteLength(progress) > maximumMemoryDocumentBytes) {
    throw new Error(`Task progress byte budget exceeded: ${maximumMemoryDocumentBytes}`);
  }
  const effectiveMemoryRoot = taskMemoryRoot(task.projectRoot, memoryRoot);
  const corePath = join(effectiveMemoryRoot, 'core.md');
  withMemoryLock(effectiveMemoryRoot, () => {
    validateMemoryPreflight(effectiveMemoryRoot, 'project');
    let core = readMemoryDocument(corePath);
    const reference = `memory:working/${task.id}/progress`;
    const coreMetadata = parseFrontmatter(core);
    const updated =
      [
        String(coreMetadata.get('created') || ''),
        String(coreMetadata.get('updated') || ''),
        task.updated.slice(0, 10),
      ]
        .sort()
        .at(-1) ?? task.updated.slice(0, 10);
    if (task.status === 'complete' || task.status === 'superseded') {
      core = removeCoreReference(core, 'Active Work', reference, updated);
    } else {
      const objective = escapeCoreLabel(task.objective.replace(/\s+/g, ' ').trim());
      const nextAction = escapeCoreLabel(
        task.nextAction.replace(/\s+/g, ' ').trim() || 'continue from task status',
      );
      const entry = `- ${task.status} task ${task.id}: ${objective}; next: ${nextAction}; ${reference}`;
      core = upsertCoreReference(core, 'Active Work', entry, reference, updated);
    }
    writeValidated(
      effectiveMemoryRoot,
      [
        { path: taskFile, content: taskContent },
        { path: progressFile, content: progress },
        { path: corePath, content: core },
      ],
      io,
      { rootKind: 'project' },
    );
  });
}
