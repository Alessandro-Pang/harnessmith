import { existsSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { atomicWrite } from '@kyrbis/shared/filesystem/atomic-write';
import { sha256Text } from '../canonical-json.js';
import { readStorageBody } from '../storage-body.js';
import { StorageFailureError } from '../storage-errors.js';
import {
  assertManagedRegularFile,
  fsyncDirectory,
  fsyncFile,
  storageFileMode,
} from '../storage-layout.js';
import type { StorageOperationRow } from '../write/write-journal.js';

/** Crash-scene body state and exact pre-image/staging cleanup for recovery. */
type BodyState = 'absent' | 'new' | 'preimage' | 'unknown';

export function bodyState(root: string, operation: StorageOperationRow): BodyState {
  const bodyAbs = join(root, operation.body_path);
  if (!existsSync(bodyAbs)) return 'absent';
  let current: string;
  try {
    current = readStorageBody(root, operation.body_path);
  } catch {
    return 'unknown';
  }
  if (sha256Text(current) === operation.body_file_digest) return 'new';
  if (operation.preimage_existed === 1 && operation.preimage_path) {
    try {
      const preimage = readStorageBody(root, operation.preimage_path);
      if (current === preimage) return 'preimage';
    } catch {
      return 'unknown';
    }
  }
  return 'unknown';
}

export function restorePreimage(root: string, operation: StorageOperationRow): void {
  const bodyAbs = join(root, operation.body_path);
  if (operation.preimage_existed === 1 && operation.preimage_path) {
    assertManagedRegularFile(root, join(root, operation.preimage_path), 'Recovery pre-image');
    const preimage = readStorageBody(root, operation.preimage_path);
    atomicWrite(bodyAbs, preimage, storageFileMode);
    fsyncFile(bodyAbs);
  } else if (existsSync(bodyAbs)) {
    rmSync(bodyAbs);
  }
  fsyncDirectory(dirname(bodyAbs));
}

export function removeOperationFile(root: string, relative: string, expectedDigest?: string): void {
  const path = join(root, relative);
  if (!existsSync(path)) return;
  assertManagedRegularFile(root, path, 'Recovery cleanup target');
  if (expectedDigest !== undefined) {
    const content = readStorageBody(root, relative);
    if (sha256Text(content) !== expectedDigest) {
      throw new StorageFailureError('recovery-required', `Recovery file drifted: ${relative}`);
    }
  }
  rmSync(path);
  fsyncDirectory(dirname(path));
}
