import {
  chmodSync,
  closeSync,
  constants,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
} from 'node:fs';
import { join } from 'node:path';
import { UnsupportedSchemaError } from '@kyrbis/shared/errors/unsupported-schema';
import { assertSafePath } from '@kyrbis/shared/filesystem/path';
import { withMemoryLock } from '../../filesystem/locking/memory-lock.js';
import { modeMatches } from '../../filesystem/portable-mode.js';
import { memorySchemaVersion } from './memory-identity.js';
import { createStorageDb, openStorageDb, storageDbPath } from './storage-db.js';
import { StorageFailureError } from './storage-errors.js';
import { storageSchemaIssues } from './storage-schema.js';

/**
 * Managed schema 2 layout (design §3.3.1):
 *
 * ```text
 * <memory-root>/
 * ├─ metadata.sqlite   (+ -wal/-shm, device-local only)
 * ├─ content/<namespace-id>/<memory-id>.md
 * ├─ staging/
 * └─ recovery/
 * ```
 *
 * Legacy skeletons and any unmanaged entry fail closed; nothing is migrated,
 * converted or deleted automatically.
 */
export type StorageLayoutState = 'absent' | 'managed' | 'legacy' | 'occupied';

const managedRootEntries = new Set([
  'metadata.sqlite',
  'metadata.sqlite-wal',
  'metadata.sqlite-shm',
  'content',
  'staging',
  'recovery',
]);

export const storageDirectoryMode = 0o700;
export const storageFileMode = 0o600;

export function detectStorageLayout(root: string): StorageLayoutState {
  let entry: import('node:fs').Stats;
  try {
    entry = lstatSync(root);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'absent';
    throw error;
  }
  if (entry.isSymbolicLink() || !entry.isDirectory()) return 'occupied';
  const names = readdirSync(root);
  if (names.includes('metadata.sqlite')) {
    return names.every((name) => managedRootEntries.has(name)) ? 'managed' : 'occupied';
  }
  if (names.length === 0) return 'absent';
  if (names.includes('core.md') || names.includes('profile.md')) return 'legacy';
  if (
    names.includes('README.md') &&
    names.some((name) =>
      ['inputs', 'sessions', 'working', 'distilled', 'reviews', 'evidence', '_archive'].includes(
        name,
      ),
    )
  ) {
    return 'legacy';
  }
  return 'occupied';
}

export function assertManagedRegularFile(root: string, path: string, subject: string): void {
  assertSafePath(root, path);
  const entry = lstatSync(path);
  if (entry.isSymbolicLink() || !entry.isFile() || entry.nlink !== 1) {
    throw new StorageFailureError(
      'storage-inconsistent',
      `${subject} must be a regular non-linked file: ${path}`,
    );
  }
  if (process.platform !== 'win32' && !modeMatches(entry.mode, storageFileMode)) {
    throw new StorageFailureError('storage-inconsistent', `${subject} must use mode 0600: ${path}`);
  }
}

/** fsync a regular file through a read-only descriptor. */
export function fsyncFile(path: string): void {
  const descriptor = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  try {
    fsyncSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
}

/**
 * fsync a directory entry. Platforms without directory fsync semantics report
 * degraded durability instead of claiming an equal power-loss guarantee.
 */
export function fsyncDirectory(path: string): boolean {
  if (process.platform === 'win32') return false;
  try {
    const descriptor = openSync(path, constants.O_RDONLY);
    try {
      fsyncSync(descriptor);
    } finally {
      closeSync(descriptor);
    }
    return true;
  } catch {
    return false;
  }
}

function ensureManagedDirectory(root: string, name: string): void {
  const path = join(root, name);
  assertSafePath(root, path);
  if (!existsSync(path)) {
    mkdirSync(path, { mode: storageDirectoryMode });
  }
  const entry = lstatSync(path);
  if (entry.isSymbolicLink() || !entry.isDirectory()) {
    throw new StorageFailureError('layout-occupied', `Managed directory is occupied: ${path}`);
  }
  if (process.platform !== 'win32' && !modeMatches(entry.mode, storageDirectoryMode)) {
    chmodSync(path, storageDirectoryMode);
  }
}

export interface StorageInitialization {
  action: 'initialized' | 'unchanged';
  root: string;
}

/**
 * Clean-install initialization of one Memory root. The caller must hold the
 * runtime mutation authorization; the root lock is acquired here.
 */
export function initializeStorageRoot(root: string): StorageInitialization {
  return withMemoryLock(root, () => initializeStorageRootUnlocked(root), [], {
    directoryMode: storageDirectoryMode,
  });
}

/** Initialization body for callers that already hold the Memory root lock. */
export function initializeStorageRootUnlocked(root: string): StorageInitialization {
  const layout = detectStorageLayout(root);
  if (layout === 'legacy') {
    throw new UnsupportedSchemaError('Memory root layout', 'legacy-markdown', memorySchemaVersion);
  }
  if (layout === 'occupied') {
    throw new StorageFailureError('layout-occupied', `Memory root layout is occupied: ${root}`);
  }
  if (process.platform !== 'win32' && !modeMatches(lstatSync(root).mode, storageDirectoryMode)) {
    chmodSync(root, storageDirectoryMode);
  }
  for (const name of ['content', 'staging', 'recovery']) ensureManagedDirectory(root, name);
  const dbPath = storageDbPath(root);
  if (layout === 'managed' && existsSync(dbPath)) {
    const db = openStorageDb(root);
    try {
      const issues = storageSchemaIssues(db);
      if (issues.length > 0) {
        throw new UnsupportedSchemaError('Memory SQLite schema', 'mismatch', memorySchemaVersion);
      }
    } finally {
      db.close();
    }
    return { action: 'unchanged' as const, root };
  }
  const db = createStorageDb(root);
  db.close();
  if (process.platform !== 'win32') {
    chmodSync(dbPath, storageFileMode);
    for (const suffix of ['-wal', '-shm']) {
      const sidecar = `${dbPath}${suffix}`;
      if (existsSync(sidecar)) chmodSync(sidecar, storageFileMode);
    }
  }
  fsyncFile(dbPath);
  fsyncDirectory(root);
  return { action: 'initialized' as const, root };
}
