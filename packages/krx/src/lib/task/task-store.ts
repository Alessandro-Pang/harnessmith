import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { errorMessage } from '@kyrbis/shared/errors/error-message';
import {
  assertSafePath,
  canonicalPath,
  sameCanonicalPath,
  sameExistingPath,
} from '@kyrbis/shared/filesystem/path';
import { containsHighConfidenceSecret } from '@kyrbis/shared/security/high-confidence-secret';
import type { Io, ProjectSnapshot, TaskRecord } from '../../types.js';
import { escapeCoreLabel } from '../contract/core-label.js';
import { parseFrontmatter } from '../contract/frontmatter.js';
import { assertTaskId } from '../contract/task-identity.js';
import { readBoundedRegularFile } from '../filesystem/bounded-file.js';
import { withExclusiveDirectoryLock } from '../filesystem/locking/exclusive-lock.js';
import { withMemoryLock } from '../filesystem/locking/memory-lock.js';
import { removeCoreReference, upsertCoreReference } from '../memory/core/memory-core.js';
import { maximumMemoryDocumentBytes, readMemoryDocument } from '../memory/core/memory-path.js';
import { validateMemoryPreflight } from '../memory/core/memory-preflight.js';
import { writeValidated } from '../memory/core/memory-write.js';
import {
  assertNoHighConfidenceSecret,
  assertNoHighConfidenceSecretInValue,
} from '../security/secret-hygiene.js';
import { projectSnapshot, resolveProjectRoot } from '../workspace/project-snapshot.js';
import { normalizeTaskRecord } from './task-record.js';

export function projectRoot(input: string): string {
  return resolveProjectRoot(input);
}

/**
 * Task state lives under the resolved central project memory root. Callers
 * must pass `context.memoryRoot` explicitly so ledger, progress, and core stay
 * in one transaction root; there is no checkout-local fallback. `root` always
 * remains the checkout.
 */
export function taskDirectory(_root: string, id: string, memoryRoot: string): string {
  assertTaskId(id);
  assertNoHighConfidenceSecret([id], 'Task id');
  const working = resolve(memoryRoot, 'working');
  const directory = resolve(working, id);
  if (!directory.startsWith(`${working}${sep}`))
    throw new Error(`Task escapes working root: ${id}`);
  assertSafePath(memoryRoot, directory);
  return directory;
}

export function taskPath(root: string, id: string, memoryRoot: string): string {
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

export function readTaskProgress(_root: string, path: string, memoryRoot: string): string {
  return readTaskArtifact(memoryRoot, path, 'Task progress');
}

/**
 * A central store can hold Tasks from several checkouts of the same project.
 * Listing/iteration for one checkout must skip foreign ledgers instead of
 * failing on their projectRoot identity. Malformed ledgers stay visible so
 * readTask can fail closed on them.
 */
export function taskBelongsToCheckout(root: string, id: string, memoryRoot: string): boolean {
  const path = taskPath(root, id, memoryRoot);
  if (!existsSync(path)) return false;
  try {
    const raw = JSON.parse(
      readBoundedRegularFile(path, {
        maxBytes: maximumMemoryDocumentBytes,
        subject: 'Task ledger',
      }).content,
    ) as { projectRoot?: unknown };
    if (typeof raw.projectRoot !== 'string') return true;
    return sameExistingPath(raw.projectRoot, root);
  } catch {
    return true;
  }
}

export function withTaskLock<T>(
  root: string,
  id: string,
  operation: () => T,
  { create = false, memoryRoot }: { create?: boolean; memoryRoot: string },
): T {
  const directory = taskDirectory(root, id, memoryRoot);
  if (!create && !existsSync(directory)) throw new Error(`Task does not exist: ${id}`);
  if (create) mkdirSync(directory, { recursive: true });
  return withExclusiveDirectoryLock(directory, `Task ${id}`, operation);
}

export function readTask(
  root: string,
  id: string,
  memoryRoot: string,
): { path: string; value: TaskRecord; snapshot: ProjectSnapshot } {
  const path = taskPath(root, id, memoryRoot);
  const safeRoot = memoryRoot;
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

/**
 * Read and normalize one ledger without the active-checkout identity gate.
 * Dependency validation uses this to inspect blockers that may belong to
 * another workspace of the same central project; the caller checks project
 * identity. Missing, old-schema or malformed ledgers still fail closed here.
 */
export function readTaskRecordOnly(root: string, id: string, memoryRoot: string): TaskRecord {
  const path = taskPath(root, id, memoryRoot);
  assertSafePath(memoryRoot, path);
  if (!existsSync(path)) throw new Error(`Task does not exist: ${id}`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(readTaskArtifact(memoryRoot, path, 'Task ledger'));
  } catch (error) {
    const message = errorMessage(error);
    if (!message.startsWith('Task ledger') && !/symbolic link|exceeds .* bytes/i.test(message)) {
      throw new Error('Invalid task JSON');
    }
    throw error;
  }
  assertNoHighConfidenceSecretInValue(parsed, 'Task ledger');
  return normalizeTaskRecord(parsed, path);
}

export function writeTask(path: string, task: TaskRecord, io: Io, memoryRoot: string): void {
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
  withMemoryLock(memoryRoot, () => {
    assertSafePath(memoryRoot, path);
    validateMemoryPreflight(memoryRoot, 'task');
    writeValidated(memoryRoot, [{ path, content }], io, { rootKind: 'task' });
  });
}

export function writeTaskWithProgress(
  taskFile: string,
  task: TaskRecord,
  progressFile: string,
  progress: string,
  io: Io,
  memoryRoot: string,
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
  const corePath = join(memoryRoot, 'core.md');
  withMemoryLock(memoryRoot, () => {
    validateMemoryPreflight(memoryRoot, 'task');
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
      memoryRoot,
      [
        { path: taskFile, content: taskContent },
        { path: progressFile, content: progress },
        { path: corePath, content: core },
      ],
      io,
      { rootKind: 'task' },
    );
  });
}
