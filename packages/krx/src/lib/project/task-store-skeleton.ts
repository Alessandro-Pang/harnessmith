import { existsSync, lstatSync, mkdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { atomicWrite } from '@kyrbis/shared/filesystem/atomic-write';
import { assertSafePath } from '@kyrbis/shared/filesystem/path';
import type { Runtime } from '../../types.js';
import { readBoundedRegularFile } from '../filesystem/bounded-file.js';
import { withMemoryLock } from '../filesystem/locking/memory-lock.js';
import { readTemplate, render } from '../filesystem/templates.js';
import { maximumMemoryDocumentBytes } from '../memory/core/memory-path.js';
import {
  assertExactFileState,
  cleanupTrackedDirectories,
  type ExactDirectoryIdentity,
  type ExactFileState,
  restoreExactFileState,
  snapshotDirectoryIdentity,
} from '../memory/core/memory-write.js';
import { removeCreatedFile } from './project-memory-skeleton.js';

interface FileSnapshot {
  path: string;
  exists: boolean;
  content: string;
  mode: number;
}

function snapshot(path: string): FileSnapshot {
  if (!existsSync(path)) return { path, exists: false, content: '', mode: 0o644 };
  const entry = lstatSync(path);
  if (!entry.isFile() || entry.isSymbolicLink()) {
    throw new Error(`Project memory transaction requires a regular file: ${path}`);
  }
  return {
    path,
    exists: true,
    content: readBoundedRegularFile(path, {
      maxBytes: maximumMemoryDocumentBytes,
      subject: 'Project transaction file',
    }).content,
    mode: entry.mode & 0o777,
  };
}

function restore(
  target: string,
  snapshots: FileSnapshot[],
  attempted: ReadonlyMap<string, ExactFileState>,
): string[] {
  const errors: string[] = [];
  for (const entry of [...snapshots].reverse()) {
    const candidate = attempted.get(entry.path);
    if (!candidate) continue;
    const error = restoreExactFileState(target, entry.path, entry, candidate);
    if (error) errors.push(error);
  }
  return errors;
}

/**
 * Initialize the independent Task v4 store root (README/core work-state
 * routing plus `working/` ledgers). This skeleton belongs to the Task owner,
 * not to Memory: the schema 2 Memory root never receives these files.
 */
export function initializeTaskStoreSkeleton(
  runtime: Runtime,
  projectRoot: string,
  taskRoot: string,
): { created: string[]; rollback: (errors: string[]) => void } {
  const taskFiles = ['README.md', 'core.md'].map((name) => join(taskRoot, name));
  for (const path of taskFiles) assertSafePath(taskRoot, path);
  return withMemoryLock(taskRoot, ({ rootExisted }) => {
    let snapshots: FileSnapshot[] = [];
    const attempted = new Map<string, ExactFileState>();
    const createdRoot: ExactDirectoryIdentity | undefined = rootExisted
      ? undefined
      : snapshotDirectoryIdentity(taskRoot);
    try {
      snapshots = taskFiles.map(snapshot);
      for (const entry of snapshots) attempted.set(entry.path, entry);
      const snapshotsByPath = new Map(snapshots.map((entry) => [entry.path, entry]));
      mkdirSync(taskRoot, { recursive: true });
      const created: string[] = [];
      const written = new Map<string, string>();
      for (const name of ['README.md', 'core.md']) {
        const destination = join(taskRoot, name);
        const content = render(runtime, readTemplate(runtime, `project-agent-docs/${name}`), {
          PROJECT_KEY: basename(projectRoot),
        });
        const before = snapshotsByPath.get(destination);
        if (!before) throw new Error(`Task store snapshot is missing: ${destination}`);
        if (!before.exists) {
          const candidate = { exists: true, content, mode: before.mode };
          assertExactFileState(destination, before, 'Task store initialization');
          attempted.set(destination, candidate);
          atomicWrite(destination, candidate.content, candidate.mode);
          created.push(destination);
          written.set(destination, content);
        }
      }
      return {
        created,
        rollback: (errors: string[]) => {
          for (const [path, content] of written) {
            if (!existsSync(path)) {
              errors.push(path);
              continue;
            }
            removeCreatedFile(path, content, errors);
          }
        },
      };
    } catch (error) {
      const rollbackErrors = restore(taskRoot, snapshots, attempted);
      if (createdRoot) {
        rollbackErrors.push(...cleanupTrackedDirectories([createdRoot], 'created task store'));
      }
      if (rollbackErrors.length > 0) {
        throw new Error(
          `Task store initialization failed and rollback was incomplete: ${String(error)}; unresolved paths: ${rollbackErrors.join('; ')}`,
          { cause: error instanceof Error ? error : undefined },
        );
      }
      throw error;
    }
  });
}
