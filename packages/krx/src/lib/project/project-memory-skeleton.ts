import { existsSync, lstatSync, readdirSync, rmdirSync, rmSync, type Stats } from 'node:fs';
import { join } from 'node:path';
import { assertSafePath, sameCanonicalPath } from '@kyrbis/shared/filesystem/path';
import type { Runtime } from '../../types.js';
import { readBoundedRegularFile } from '../filesystem/bounded-file.js';
import { withMemoryLock } from '../filesystem/locking/memory-lock.js';
import { maximumMemoryDocumentBytes } from '../memory/core/memory-path.js';
import { centralProjectMemoryRoot } from '../memory/project/central-store.js';
import { readProjectBinding } from '../memory/project/project-registry-files.js';
import { openStorageDb, storageDbPath } from '../memory/storage/storage-db.js';
import {
  detectStorageLayout,
  initializeStorageRootUnlocked,
  storageDirectoryMode,
} from '../memory/storage/storage-layout.js';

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

const storageRootEntries = new Set([
  'metadata.sqlite',
  'metadata.sqlite-wal',
  'metadata.sqlite-shm',
  'content',
  'staging',
  'recovery',
]);

/**
 * Undo only a pristine schema 2 clean install. Any document, operation,
 * foreign entry or identity drift is retained fail-closed and reported as an
 * unresolved recovery path; nothing is migrated or silently deleted.
 */
function rollbackStorageInitialization(root: string, rootExisted: boolean, errors: string[]): void {
  let names: string[];
  try {
    names = readdirSync(root);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT' && !rootExisted) return;
    errors.push(root);
    return;
  }
  if (!names.every((name) => storageRootEntries.has(name))) return;
  const dbPath = storageDbPath(root);
  if (names.includes('metadata.sqlite')) {
    try {
      const db = openStorageDb(root, { readOnly: true });
      try {
        const documents = (
          db.prepare('SELECT COUNT(*) AS total FROM memory_documents').get() as { total: number }
        ).total;
        const operations = (
          db.prepare('SELECT COUNT(*) AS total FROM storage_operations').get() as { total: number }
        ).total;
        if (documents > 0 || operations > 0) {
          errors.push(dbPath);
          return;
        }
      } finally {
        db.close();
      }
    } catch {
      errors.push(dbPath);
      return;
    }
  }
  for (const directory of ['content', 'staging', 'recovery']) {
    const path = join(root, directory);
    if (existsSync(path) && readdirSync(path).length > 0) {
      errors.push(path);
      return;
    }
  }
  try {
    for (const suffix of ['', '-wal', '-shm']) {
      const path = `${dbPath}${suffix}`;
      if (existsSync(path)) rmSync(path);
    }
    for (const directory of ['content', 'staging', 'recovery']) {
      const path = join(root, directory);
      if (existsSync(path)) rmdirSync(path);
    }
    if (!rootExisted) rmdirSync(root);
  } catch {
    errors.push(root);
  }
}

/**
 * Clean-install the managed schema 2 SQLite/Markdown layout under the central
 * Memory lock. Legacy skeletons and occupied roots fail closed; no README/core
 * Markdown fact source is created. Rollback only removes a pristine install.
 */
export function initializeMemorySkeleton(
  runtime: Runtime,
  target: string,
  memoryRoot: string,
): { created: string[]; rollback: (errors: string[]) => void } {
  void runtime;
  void target;
  assertSafePath(memoryRoot, memoryRoot);
  return withMemoryLock(
    memoryRoot,
    ({ rootExisted }) => {
      const rollback = (errors: string[]) =>
        rollbackStorageInitialization(memoryRoot, rootExisted, errors);
      try {
        const initialization = initializeStorageRootUnlocked(memoryRoot);
        const created =
          initialization.action === 'initialized'
            ? [
                storageDbPath(memoryRoot),
                join(memoryRoot, 'content'),
                join(memoryRoot, 'staging'),
                join(memoryRoot, 'recovery'),
              ]
            : [];
        return { created, rollback };
      } catch (error) {
        const layout = detectStorageLayout(memoryRoot);
        // A fail-closed rejection (legacy/occupied) created nothing; only a
        // partial clean install needs the pristine rollback attempt.
        if (layout === 'legacy' || layout === 'occupied') throw error;
        const rollbackErrors: string[] = [];
        rollback(rollbackErrors);
        if (rollbackErrors.length > 0) {
          throw new Error(
            `Project memory initialization failed and rollback was incomplete: ${String(error)}; unresolved paths: ${rollbackErrors.join('; ')}`,
            { cause: error instanceof Error ? error : undefined },
          );
        }
        throw error;
      }
    },
    [],
    { directoryMode: storageDirectoryMode },
  );
}
