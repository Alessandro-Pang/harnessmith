import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { documentConsistencyIssues } from '../check/storage-check.js';
import type { SqliteConnection } from '../driver/contracts.js';
import { withImmediateTransaction } from '../storage-db.js';
import type { StorageOperationRow } from '../write/write-journal.js';
import type { StorageRecoveryOutcome } from './storage-recover.js';
import { bodyState, removeOperationFile, restorePreimage } from './storage-recover-scene.js';

export function blocked(
  operationId: string,
  phase: StorageOperationRow['phase'],
): StorageRecoveryOutcome {
  return { status: 'blocked', operationId, phase, reasonCode: 'identity-drift' };
}

/** Restore the recorded pre-image and mark the operation rolled back. */
export function rollbackToPreimage(
  root: string,
  db: SqliteConnection,
  operation: StorageOperationRow,
  now: string,
): StorageRecoveryOutcome {
  const operationId = operation.operation_id;
  const state = bodyState(root, operation);
  const preimageMissing =
    operation.preimage_existed === 1 &&
    operation.preimage_path !== null &&
    !existsSync(join(root, operation.preimage_path));
  if (preimageMissing) {
    // The pre-image was never captured (crash between journal registration
    // and the pre-image write) or was removed externally. Rolling back is only
    // safe while the operation never replaced the body and the body still
    // verifies as the committed original; otherwise keep the whole scene.
    if (
      operation.phase !== 'prepared' ||
      documentConsistencyIssues(db, root, operation.memory_id).length > 0
    ) {
      return blocked(operationId, operation.phase);
    }
  } else {
    if (state === 'unknown') return blocked(operationId, operation.phase);
    // An update whose body was deleted externally leaves the pre-image as the
    // only copy of the original content: never destroy it through a rollback.
    // A created document (preimage_existed=0) may legitimately be absent.
    if (state === 'absent' && operation.preimage_existed === 1) {
      return blocked(operationId, operation.phase);
    }
    if (state === 'new') restorePreimage(root, operation);
  }
  removeOperationFile(root, operation.staging_path, operation.body_file_digest);
  if (operation.preimage_path) removeOperationFile(root, operation.preimage_path);
  withImmediateTransaction(db, () => {
    db.prepare(
      'UPDATE storage_operations SET phase = ?, updated_at = ? WHERE operation_id = ?',
    ).run('rolled-back', now, operationId);
  });
  return {
    status: 'recovered',
    operationId,
    phase: 'rolled-back',
    reasonCode: 'recovered-pre-image',
  };
}
