import { existsSync, lstatSync, mkdirSync, rmSync, type Stats } from 'node:fs';
import { basename, join } from 'node:path';
import { atomicWrite } from '@harnessmith/shared/filesystem/atomic-write';
import { assertSafePath, sameCanonicalPath } from '@harnessmith/shared/filesystem/path';
import type { Runtime } from '../../types.js';
import { readBoundedRegularFile } from '../filesystem/bounded-file.js';
import { withMemoryLock } from '../filesystem/memory-lock.js';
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
import { centralProjectMemoryRoot } from '../memory/project/central-store.js';
import { readProjectBinding } from '../memory/project/project-registry-files.js';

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
 * The projection path must be free before any initialization side effect. A
 * real directory (or any non-link entry) is occupied old content: it is
 * rejected without being read, migrated, or deleted. A symlink is acceptable
 * only when it belongs to the current binding's central root; an unmanaged
 * link is rejected fail-closed.
 */
export function assertProjectionPathAvailable(runtime: Runtime, projectRoot: string): void {
  const link = join(projectRoot, '.agent-docs');
  let entry: Stats;
  try {
    entry = lstatSync(link);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  if (!entry.isSymbolicLink()) {
    throw new Error(`Project Memory path is occupied by an existing directory or file: ${link}`);
  }
  const binding = readProjectBinding(runtime.stateRoot, projectRoot);
  if (!binding || !sameCanonicalPath(link, centralProjectMemoryRoot(runtime, binding.projectId))) {
    throw new Error(`Project Memory path is occupied by an unmanaged symbolic link: ${link}`);
  }
}

/** Remove a file only when it still holds exactly the bytes this call wrote. */
export function removeCreatedFile(path: string, expectedContent: string, errors: string[]): void {
  try {
    if (!existsSync(path)) return;
    const entry = lstatSync(path);
    if (!entry.isFile() || entry.isSymbolicLink() || entry.nlink !== 1) {
      errors.push(path);
      return;
    }
    const current = readBoundedRegularFile(path, {
      maxBytes: maximumMemoryDocumentBytes,
      subject: 'Initialization rollback',
    }).content;
    if (current !== expectedContent) {
      errors.push(path);
      return;
    }
    rmSync(path, { force: true });
  } catch {
    errors.push(path);
  }
}

/** Create the README/core skeleton under the central Memory lock, with rollback. */
export function initializeMemorySkeleton(
  runtime: Runtime,
  target: string,
  memoryRoot: string,
): { created: string[]; rollback: (errors: string[]) => void } {
  const memoryFiles = ['README.md', 'core.md'].map((name) => join(memoryRoot, name));
  for (const path of memoryFiles) assertSafePath(memoryRoot, path);
  return withMemoryLock(memoryRoot, ({ rootExisted }) => {
    let snapshots: FileSnapshot[] = [];
    const attempted = new Map<string, ExactFileState>();
    const createdRoot: ExactDirectoryIdentity | undefined = rootExisted
      ? undefined
      : snapshotDirectoryIdentity(memoryRoot);
    try {
      snapshots = memoryFiles.map(snapshot);
      for (const entry of snapshots) attempted.set(entry.path, entry);
      const snapshotsByPath = new Map(snapshots.map((entry) => [entry.path, entry]));
      mkdirSync(memoryRoot, { recursive: true });
      const created: string[] = [];
      const written = new Map<string, string>();
      for (const name of ['README.md', 'core.md']) {
        const destination = join(memoryRoot, name);
        const content = render(runtime, readTemplate(runtime, `project-agent-docs/${name}`), {
          PROJECT_KEY: basename(target),
        });
        const before = snapshotsByPath.get(destination);
        if (!before) throw new Error(`Project memory snapshot is missing: ${destination}`);
        if (!before.exists) {
          const candidate = { exists: true, content, mode: before.mode };
          assertExactFileState(destination, before, 'Project memory initialization');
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
      const rollbackErrors = restore(target, snapshots, attempted);
      if (createdRoot) {
        rollbackErrors.push(...cleanupTrackedDirectories([createdRoot], 'created project memory'));
      }
      if (rollbackErrors.length > 0) {
        throw new Error(
          `Project memory initialization failed and rollback was incomplete: ${String(error)}; unresolved paths: ${rollbackErrors.join('; ')}`,
          { cause: error instanceof Error ? error : undefined },
        );
      }
      throw error;
    }
  });
}
