import { existsSync, renameSync, rmdirSync, rmSync } from 'node:fs';
import { dirname, sep } from 'node:path';
import type { Runtime } from '../../types.js';
import { atomicWrite } from '../filesystem/files.js';
import {
  type ExactDirectoryIdentity,
  restoreExactFileState,
  snapshotDirectoryIdentity,
} from '../memory/memory-write.js';
import { bindingPath, readProjectBinding } from '../memory/project-registry-files.js';
import { type MoveJournal, sameJsonValue } from './project-move-journal.js';

export function sameDirectoryIdentity(
  left: ExactDirectoryIdentity,
  right: ExactDirectoryIdentity,
): boolean {
  return left.dev === right.dev && left.ino === right.ino && left.birthtimeMs === right.birthtimeMs;
}

/** Removes only byte-verified claimed files; empty directories are rmdir-ed, never recursed. */
function removeClaimedTargetFiles(
  newMemory: string,
  rebasedPaths: Array<{ path: string; content: string }>,
): string[] {
  const errors: string[] = [];
  for (const { path, content } of rebasedPaths) {
    const error = restoreExactFileState(
      newMemory,
      path,
      { exists: false, content: '', mode: 0o644 },
      { exists: true, content, mode: 0o644 },
    );
    if (error) errors.push(error);
  }
  const directories = new Set<string>();
  for (const { path } of rebasedPaths) {
    let current = dirname(path);
    while (current.startsWith(`${newMemory}${sep}`)) {
      directories.add(current);
      current = dirname(current);
    }
  }
  for (const directory of [...directories].sort((left, right) => right.length - left.length)) {
    try {
      rmdirSync(directory);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT' && code !== 'ENOTEMPTY') errors.push(`${directory}: ${String(error)}`);
    }
  }
  return errors;
}

/**
 * Restores the pre-move state after a failed legacy move. Only this move's
 * verified claims are removed; user content and foreign bindings stay intact.
 */
export function rollbackLegacyMove(
  runtime: Runtime,
  journal: MoveJournal,
  oldMemory: string,
  newMemory: string,
  rootIdentity: ExactDirectoryIdentity | undefined,
  rebasedPaths: Array<{ path: string; content: string }>,
  quarantinePath: string,
): string[] {
  const errors: string[] = [];
  if (!existsSync(oldMemory) && existsSync(quarantinePath)) {
    try {
      renameSync(quarantinePath, oldMemory);
    } catch (error) {
      errors.push(`${oldMemory}: source restore failed: ${String(error)}`);
    }
  }
  try {
    const published = readProjectBinding(runtime.stateRoot, journal.proposal.newRoot);
    if (published && sameJsonValue(published, journal.newBinding)) {
      rmSync(bindingPath(runtime.stateRoot, journal.proposal.newRoot), { force: true });
    }
  } catch {
    // An unreadable binding path is not this move's claim; leave it untouched.
  }
  try {
    if (!readProjectBinding(runtime.stateRoot, journal.proposal.oldRoot)) {
      atomicWrite(
        bindingPath(runtime.stateRoot, journal.proposal.oldRoot),
        `${JSON.stringify(journal.oldBinding, null, 2)}\n`,
        0o600,
      );
    }
  } catch (error) {
    errors.push(`old binding restore failed: ${String(error)}`);
  }
  errors.push(...removeClaimedTargetFiles(newMemory, rebasedPaths));
  if (rootIdentity && existsSync(newMemory)) {
    try {
      if (sameDirectoryIdentity(snapshotDirectoryIdentity(newMemory), rootIdentity)) {
        rmdirSync(newMemory);
      }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT' && code !== 'ENOTEMPTY') errors.push(`${newMemory}: ${String(error)}`);
    }
  }
  return errors;
}
