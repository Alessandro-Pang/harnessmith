import { existsSync } from 'node:fs';
import { join } from 'node:path';
import memoryStorageOperationSchema from '../../../../../../../template/skills/krx-harness/assets/schemas/memory-storage-operation.schema.json' with {
  type: 'json',
};
import { assertMatchesSchema, compileJsonSchema } from '../../../schema/assert-json-schema.js';
import { sha256Text } from '../canonical-json.js';
import { documentConsistencyIssues, readStorageBody } from '../check/storage-check.js';
import { committedCoreReachabilityIssues } from '../core-projection.js';
import type { SqliteConnection } from '../driver/contracts.js';
import { withImmediateTransaction } from '../storage-db.js';
import { readDocumentRow } from '../storage-rows.js';
import { readStorageOperation, type StorageOperationRow } from '../write/write-validated.js';
import { blocked, rollbackToPreimage } from './storage-recover-rollback.js';
import { bodyState, removeOperationFile } from './storage-recover-scene.js';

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
  // Roll-forward reuses the post-commit check, including Core reachability:
  // an unreachable Core keeps the operation blocked and the scene intact.
  const issues = [
    ...documentConsistencyIssues(db, root, operation.memory_id),
    ...(row === undefined
      ? []
      : committedCoreReachabilityIssues(db, operation.memory_id, row.status)),
  ];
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

function cleanupTerminal(
  root: string,
  db: SqliteConnection,
  operation: StorageOperationRow,
): StorageRecoveryOutcome {
  // Cleanup is only safe while the committed scene still matches the journal:
  // row digest, body identity/content, operation paths and Core reachability
  // are all verified. Manual edits block cleanup so the pre-image is never
  // destroyed silently.
  const row = readDocumentRow(db, operation.memory_id);
  const issues = [
    ...documentConsistencyIssues(db, root, operation.memory_id),
    ...(row === undefined
      ? []
      : committedCoreReachabilityIssues(db, operation.memory_id, row.status)),
  ];
  if (
    !row ||
    row.content_digest !== operation.content_digest ||
    row.body_path !== operation.body_path ||
    bodyState(root, operation) !== 'new' ||
    issues.length > 0
  ) {
    return {
      status: 'blocked',
      operationId: operation.operation_id,
      phase: operation.phase,
      reasonCode: 'recovery-required',
    };
  }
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
  let current: string | undefined;
  if (existsSync(bodyAbs)) {
    try {
      current = readStorageBody(root, operation.body_path);
    } catch {
      return blocked(operationId, operation.phase);
    }
    if (sha256Text(current) === operation.body_file_digest) {
      return blocked(operationId, operation.phase);
    }
  }
  // An update rollback is only terminal when the body still holds the recorded
  // pre-image. Any other content means the pre-image is the last copy of the
  // original, so nothing may be removed.
  if (operation.preimage_existed === 1) {
    if (!operation.preimage_path || current === undefined)
      return blocked(operationId, operation.phase);
    let preimage: string;
    try {
      preimage = readStorageBody(root, operation.preimage_path);
    } catch {
      return blocked(operationId, operation.phase);
    }
    if (sha256Text(current) !== sha256Text(preimage)) return blocked(operationId, operation.phase);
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
      return cleanupTerminal(root, db, operation);
    case 'rolled-back':
      return terminalRolledBack(root, operation);
    default:
      return blocked(operationId, operation.phase);
  }
}
