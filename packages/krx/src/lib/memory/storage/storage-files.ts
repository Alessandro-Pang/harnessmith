import { closeSync, constants, fsyncSync, lstatSync, openSync } from 'node:fs';
import { assertSafePath } from '@kyrbis/shared/filesystem/path';
import { modeMatches } from '../../filesystem/portable-mode.js';
import { StorageFailureError } from './storage-errors.js';

/**
 * Managed storage file safety primitives shared by the layout, the DB open
 * path and the read-only check. Files must be regular, non-symlinked and
 * non-hardlinked with mode 0600 on POSIX platforms; nothing is auto-repaired.
 */
export const storageDirectoryMode = 0o700;
export const storageFileMode = 0o600;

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

/**
 * Read-only variant for diagnostics: reports problems instead of throwing so
 * `memory check` stays queryable on an unsafe store.
 */
export function managedRegularFileIssues(path: string, subject: string): string[] {
  let entry: ReturnType<typeof lstatSync>;
  try {
    entry = lstatSync(path);
  } catch (error) {
    return [`${subject} is unreadable: ${path}: ${String(error)}`];
  }
  const issues: string[] = [];
  if (entry.isSymbolicLink() || !entry.isFile() || entry.nlink !== 1) {
    issues.push(`${subject} must be a regular non-linked file: ${path}`);
  }
  if (process.platform !== 'win32' && !modeMatches(entry.mode, storageFileMode)) {
    issues.push(`${subject} must use mode 0600: ${path}`);
  }
  return issues;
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
