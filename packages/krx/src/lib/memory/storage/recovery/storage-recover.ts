import { existsSync } from 'node:fs';
import { join } from 'node:path';
import memoryStorageOperationSchema from '../../../../../../../template/skills/krx-harness/assets/schemas/memory-storage-operation.schema.json' with {
  type: 'json',
};
import { assertMatchesSchema, compileJsonSchema } from '../../../schema/assert-json-schema.js';
import { sha256Text } from '../canonical-json.js';
import { documentConsistencyIssues, readStorageBody } from '../check/storage-check.js';
import type { SqliteConnection } from '../driver/contracts.js';
import { withImmediateTransaction } from '../storage-db.js';
import { readDocumentRow } from '../storage-rows.js';
import { readStorageOperation, type StorageOperationRow } from '../write/write-validated.js';
import { bodyState, removeOperationFile, restorePreimage } from './storage-recover-scene.js';

const storageOperationValidator = compileJsonSchema(memoryStorageOperationSchema);

/**
 * Explicit recovery (design §3.3.4). Only the recorded operationId, paths and
 * digests are accepted; identity drift, manual edits and unknown phases stay
 * blocked. Before the metadata commit the pre-image is restored; after it the
 * operation may only roll forward. The caller holds the Memory root lock.
 */
export interface StorageRecoveryOutcome {
  status: 'recovered' | 'unchanged' | 'blocked';
  operationId: string;
  phase: StorageOperationRow['phase'];
  reasonCode:
    | 'recovered-pre-image'
    | 'recovered-roll-forward'
    | 'recovered-cleanup'
    | 'already-terminal'
    | 'identity-drift'
    | 'unknown-operation'
    | 'recovery-required';
}

function blocked(operationId: string, phase: StorageOperationRow['phase']): StorageRecoveryOutcome {
  return { status: 'blocked', operationId, phase, reasonCode: 'identity-drift' };
}

/** Restore the recorded pre-image and mark the operation rolled back. */
function rollbackToPreimage(
  root: string,
  db: SqliteConnection,
  operation: StorageOperationRow,
  now: string,
): StorageRecoveryOutcome {
  const operationId = operation.operation_id;
  const state = bodyState(root, operation);
  if (state === 'unknown') return blocked(operationId, operation.phase);
  if (state === 'new') restorePreimage(root, operation);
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

/** After the metadata commit the operation may only roll forward. */
function rollForward(
  root: string,
  db: SqliteConnection,
  operation: StorageOperationRow,
  now: string,
): StorageRecoveryOutcome {
  const operationId = operation.operation_id;
  const row = readDocumentRow(db, operation.memory_id);
  const state = bodyState(root, operation);
  const issues = documentConsistencyIssues(db, root, operation.memory_id);
  if (
    !row ||
    row.content_digest !== operation.content_digest ||
    state !== 'new' ||
    issues.length > 0
  ) {
    return {
      status: 'blocked',
      operationId,
      phase: operation.phase,
      reasonCode: 'recovery-required',
    };
  }
  withImmediateTransaction(db, () => {
    db.prepare(
      'UPDATE storage_operations SET phase = ?, updated_at = ? WHERE operation_id = ?',
    ).run('committed', now, operationId);
  });
  removeOperationFile(root, operation.staging_path, operation.body_file_digest);
  if (operation.preimage_path) removeOperationFile(root, operation.preimage_path);
  return {
    status: 'recovered',
    operationId,
    phase: 'committed',
    reasonCode: 'recovered-roll-forward',
  };
}

function cleanupTerminal(root: string, operation: StorageOperationRow): StorageRecoveryOutcome {
  removeOperationFile(root, operation.staging_path, operation.body_file_digest);
  if (operation.preimage_path) removeOperationFile(root, operation.preimage_path);
  return {
    status: 'recovered',
    operationId: operation.operation_id,
    phase: 'committed',
    reasonCode: 'recovered-cleanup',
  };
}

function terminalRolledBack(root: string, operation: StorageOperationRow): StorageRecoveryOutcome {
  const operationId = operation.operation_id;
  const bodyAbs = join(root, operation.body_path);
  if (existsSync(bodyAbs)) {
    let current: string;
    try {
      current = readStorageBody(root, operation.body_path);
    } catch {
      return blocked(operationId, operation.phase);
    }
    if (sha256Text(current) === operation.body_file_digest) {
      return blocked(operationId, operation.phase);
    }
  }
  removeOperationFile(root, operation.staging_path, operation.body_file_digest);
  if (operation.preimage_path) removeOperationFile(root, operation.preimage_path);
  return {
    status: 'unchanged',
    operationId,
    phase: 'rolled-back',
    reasonCode: 'already-terminal',
  };
}

/** Only the exact recorded paths and schema-2 operation shape are recoverable. */
function operationIdentityValid(operation: StorageOperationRow): boolean {
  const operationId = operation.operation_id;
  const expectedStaging = `staging/${operationId}.md`;
  const expectedPreimage =
    operation.preimage_existed === 1 ? `recovery/${operationId}.preimage.md` : null;
  if (operation.staging_path !== expectedStaging || operation.preimage_path !== expectedPreimage) {
    return false;
  }
  try {
    assertMatchesSchema('Memory storage operation', storageOperationValidator, {
      schemaVersion: 2,
      operationId: operation.operation_id,
      phase: operation.phase,
      memoryId: operation.memory_id,
      namespace: operation.namespace,
      bodyPath: operation.body_path,
      stagingPath: operation.staging_path,
      preimagePath: operation.preimage_path,
      preimageExisted: operation.preimage_existed === 1,
      contentDigest: operation.content_digest,
      bodyFileDigest: operation.body_file_digest,
      expectedRevision: operation.expected_revision,
      createdAt: operation.created_at,
      updatedAt: operation.updated_at,
    });
    return true;
  } catch {
    return false;
  }
}

export function recoverStorageOperation(
  root: string,
  db: SqliteConnection,
  operationId: string,
  now: string,
): StorageRecoveryOutcome {
  const operation = readStorageOperation(db, operationId);
  if (!operation) {
    return {
      status: 'blocked',
      operationId,
      phase: 'prepared',
      reasonCode: 'unknown-operation',
    };
  }
  if (!operationIdentityValid(operation)) return blocked(operationId, operation.phase);

  switch (operation.phase) {
    case 'prepared':
      return rollbackToPreimage(root, db, operation, now);
    case 'body-replaced': {
      const row = readDocumentRow(db, operation.memory_id);
      if (row && row.content_digest === operation.content_digest) {
        return blocked(operationId, operation.phase);
      }
      return rollbackToPreimage(root, db, operation, now);
    }
    case 'metadata-committed':
      return rollForward(root, db, operation, now);
    case 'committed':
      return cleanupTerminal(root, operation);
    case 'rolled-back':
      return terminalRolledBack(root, operation);
    default:
      return blocked(operationId, operation.phase);
  }
}
