import { existsSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { atomicWrite } from '@kyrbis/shared/filesystem/atomic-write';
import { sha256Text } from '../canonical-json.js';
import { readStorageBody } from '../storage-body.js';
import {
  assertManagedRegularFile,
  fsyncDirectory,
  fsyncFile,
  storageFileMode,
} from '../storage-layout.js';
import type { StorageOperationRow } from './write-journal.js';

/**
 * Clean up staging/pre-image files of an operation that failed before its
 * journal row was registered. Only exact expected content is removed; drifted
 * or foreign content is retained and reported so recovery stays explicit.
 */
export function cleanupUnregisteredStage(root: string, operation: StorageOperationRow): string[] {
  const errors: string[] = [];
  const stagingAbs = join(root, operation.staging_path);
  try {
    if (existsSync(stagingAbs)) {
      assertManagedRegularFile(root, stagingAbs, 'Unregistered staging cleanup');
      const staged = readStorageBody(root, operation.staging_path);
      if (sha256Text(staged) === operation.body_file_digest) {
        rmSync(stagingAbs);
        fsyncDirectory(dirname(stagingAbs));
      } else {
        errors.push(`staging content drifted: ${operation.staging_path}`);
      }
    }
  } catch (error) {
    errors.push(`staging cleanup failed: ${String(error)}`);
  }
  if (operation.preimage_path) {
    const preimageAbs = join(root, operation.preimage_path);
    try {
      if (existsSync(preimageAbs)) {
        assertManagedRegularFile(root, preimageAbs, 'Unregistered pre-image cleanup');
        const preimage = readStorageBody(root, operation.preimage_path);
        const bodyAbs = join(root, operation.body_path);
        const current = existsSync(bodyAbs) ? readStorageBody(root, operation.body_path) : null;
        if (current !== null && preimage === current) {
          rmSync(preimageAbs);
          fsyncDirectory(dirname(preimageAbs));
        } else {
          errors.push(`pre-image content drifted: ${operation.preimage_path}`);
        }
      }
    } catch (error) {
      errors.push(`pre-image cleanup failed: ${String(error)}`);
    }
  }
  return errors;
}

/**
 * Restore the pre-image (or remove a created body) before the metadata commit.
 * An update whose body vanished keeps the whole scene: the pre-image is the
 * only remaining copy of the original content, so nothing is cleaned up and
 * the drift is reported instead of a silent rolled-back claim.
 */
export function rollbackBody(root: string, operation: StorageOperationRow): string[] {
  const errors: string[] = [];
  const bodyAbs = join(root, operation.body_path);
  const bodyPresent = existsSync(bodyAbs);
  const bodyVanished = !bodyPresent && operation.preimage_existed === 1;
  try {
    if (bodyPresent) {
      const current = readStorageBody(root, operation.body_path);
      if (sha256Text(current) === operation.body_file_digest) {
        if (operation.preimage_existed === 1 && operation.preimage_path) {
          const preimage = readStorageBody(root, operation.preimage_path);
          atomicWrite(bodyAbs, preimage, storageFileMode);
          fsyncFile(bodyAbs);
        } else {
          rmSync(bodyAbs);
        }
        fsyncDirectory(dirname(bodyAbs));
      } else if (operation.preimage_existed === 1 && operation.preimage_path) {
        const preimage = readStorageBody(root, operation.preimage_path);
        if (current !== preimage) {
          errors.push(`body was modified outside the operation: ${operation.body_path}`);
        }
      } else {
        errors.push(`body was modified outside the operation: ${operation.body_path}`);
      }
    }
  } catch (error) {
    errors.push(`body rollback failed: ${String(error)}`);
  }
  const bodyRollbackFailed = errors.length > 0;
  const stagingAbs = join(root, operation.staging_path);
  try {
    if (existsSync(stagingAbs)) {
      const staged = readStorageBody(root, operation.staging_path);
      if (sha256Text(staged) === operation.body_file_digest) {
        if (!bodyVanished) {
          rmSync(stagingAbs);
          fsyncDirectory(dirname(stagingAbs));
        }
      } else {
        errors.push(`staging content drifted: ${operation.staging_path}`);
      }
    }
  } catch (error) {
    errors.push(`staging cleanup failed: ${String(error)}`);
  }
  if (operation.preimage_path && !bodyRollbackFailed) {
    const preimageAbs = join(root, operation.preimage_path);
    try {
      if (existsSync(preimageAbs)) {
        assertManagedRegularFile(root, preimageAbs, 'Pre-image cleanup target');
        if (!bodyVanished) {
          rmSync(preimageAbs);
          fsyncDirectory(dirname(preimageAbs));
        }
      }
      if (bodyVanished) {
        errors.push(`body was modified outside the operation: ${operation.body_path}`);
      }
    } catch (error) {
      errors.push(`pre-image cleanup failed: ${String(error)}`);
    }
  }
  return errors;
}
