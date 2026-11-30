import { existsSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { atomicWrite } from '@kyrbis/shared/filesystem/atomic-write';
import { sha256Text } from '../canonical-json.js';
import { readStorageBody } from '../storage-body.js';
import { fsyncDirectory, fsyncFile, storageFileMode } from '../storage-layout.js';
import type { StorageOperationRow } from './write-journal.js';

/** Restore the pre-image (or remove a created body) before the metadata commit. */
export function rollbackBody(root: string, operation: StorageOperationRow): string[] {
  const errors: string[] = [];
  const bodyAbs = join(root, operation.body_path);
  try {
    if (existsSync(bodyAbs)) {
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
        rmSync(stagingAbs);
        fsyncDirectory(dirname(stagingAbs));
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
        rmSync(preimageAbs);
        fsyncDirectory(dirname(preimageAbs));
      }
    } catch (error) {
      errors.push(`pre-image cleanup failed: ${String(error)}`);
    }
  }
  return errors;
}
