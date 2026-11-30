import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { assertSafePath } from '@kyrbis/shared/filesystem/path';
import { assertMatchesSchema } from '../../../schema/assert-json-schema.js';
import { sha256Text } from '../canonical-json.js';
import type { SqliteConnection } from '../driver/contracts.js';
import {
  documentContentDigest,
  type MemoryDocumentMetadata,
  renderBodyDocument,
} from '../memory-digest.js';
import { documentConsistencyIssues } from '../storage-body.js';
import { withImmediateTransaction } from '../storage-db.js';
import { StorageFailureError } from '../storage-errors.js';
import type { readDocumentRow } from '../storage-rows.js';
import {
  type FaultInjector,
  type FaultPoint,
  newOperationId,
  SimulatedCrashError,
  type StorageOperationRow,
  setPhase,
} from './write-journal.js';
import {
  assertWritePreflight,
  type DocumentWriteInput,
  memoryRecordValidator,
  operationIdPattern,
} from './write-preflight.js';
import { rollbackBody } from './write-rollback.js';
import {
  checkCommitted,
  cleanupOperation,
  commitMetadata,
  replaceBody,
  type StorageWriteOutcome,
  stageOperation,
  type WriteContext,
  writeOutcome,
} from './write-stages.js';

export {
  type FaultInjector,
  type FaultPoint,
  newOperationId,
  pendingStorageOperations,
  readStorageOperation,
  SimulatedCrashError,
  type StorageOperationRow,
} from './write-journal.js';
export type { DocumentWriteInput } from './write-preflight.js';
export type { StorageWriteOutcome } from './write-stages.js';

/** Identical content stays unchanged, but only after a consistency check. */
function unchangedWriteOutcome(
  db: SqliteConnection,
  root: string,
  existing: NonNullable<ReturnType<typeof readDocumentRow>>,
  metadata: MemoryDocumentMetadata,
  operationId: string,
): StorageWriteOutcome {
  const issues = documentConsistencyIssues(db, root, metadata.memoryId);
  if (issues.length > 0) {
    throw new StorageFailureError(
      'recovery-required',
      `Unchanged memory failed consistency check: ${issues.join('; ')}`,
    );
  }
  return {
    status: 'committed',
    action: 'unchanged',
    operationId,
    memoryId: metadata.memoryId,
    contentDigest: metadata.contentDigest,
    revision: existing.revision,
    reasonCode: 'unchanged-existing-memory',
    durability: 'full',
  };
}

function prepareWriteContext(
  root: string,
  db: SqliteConnection,
  input: DocumentWriteInput,
  metadata: MemoryDocumentMetadata,
  operationId: string,
  action: 'created' | 'updated',
  revision: number,
  now: string,
  inject: (point: FaultPoint) => void,
): WriteContext {
  const stagingPath = `staging/${operationId}.md`;
  const preimagePath = `recovery/${operationId}.preimage.md`;
  const preimageExisted = existsSync(join(root, metadata.bodyPath));
  for (const path of [stagingPath, preimagePath]) assertSafePath(root, join(root, path));
  const operation: StorageOperationRow = {
    operation_id: operationId,
    phase: 'prepared',
    memory_id: metadata.memoryId,
    namespace: metadata.namespace,
    body_path: metadata.bodyPath,
    staging_path: stagingPath,
    preimage_path: preimageExisted ? preimagePath : null,
    preimage_existed: preimageExisted ? 1 : 0,
    content_digest: metadata.contentDigest,
    body_file_digest: sha256Text(renderBodyDocument(metadata.memoryId, input.body)),
    expected_revision: input.expectedRevision ?? null,
    created_at: now,
    updated_at: now,
  };
  return {
    root,
    db,
    metadata,
    body: input.body,
    links: input.links ?? [],
    operation,
    action,
    revision,
    now,
    inject,
    durability: 'full',
  };
}

/** Before the metadata commit a failure restores the exact pre-image. */
function rollbackFailedWrite(
  context: WriteContext,
  metadataCommitted: boolean,
  error: unknown,
): StorageWriteOutcome {
  const { root, db, operation, now } = context;
  const operationId = operation.operation_id;
  if (metadataCommitted) {
    throw new StorageFailureError(
      'recovery-required',
      `Memory write failed after metadata commit; roll-forward only: ${String(error)}`,
      operationId,
    );
  }
  const rollbackErrors = rollbackBody(root, operation);
  if (rollbackErrors.length > 0) {
    throw new StorageFailureError(
      'recovery-required',
      `Memory write rollback incomplete: ${rollbackErrors.join('; ')}`,
      operationId,
    );
  }
  withImmediateTransaction(db, () => setPhase(db, operationId, 'rolled-back', now));
  return writeOutcome(context, 'rolled-back', 'rolled-back-before-metadata-commit');
}

export function writeValidatedDocument(
  root: string,
  db: SqliteConnection,
  input: DocumentWriteInput,
  { fault, now }: { fault?: FaultInjector; now: string },
): StorageWriteOutcome {
  const inject = (point: FaultPoint) => fault?.inject(point);
  const { existing, revision, parentContentDigest } = assertWritePreflight(root, db, input);
  const metadata: MemoryDocumentMetadata = {
    ...input.metadata,
    revision,
    ...(parentContentDigest === undefined ? {} : { parentContentDigest }),
    contentDigest: '',
  };
  metadata.contentDigest = documentContentDigest(metadata, input.body);
  const { revision: _localRevision, ...portableRecord } = metadata;
  assertMatchesSchema('Memory schema 2 record', memoryRecordValidator, portableRecord);
  const operationId = input.operationId ?? newOperationId();
  if (!operationIdPattern.test(operationId)) {
    throw new Error(`Invalid storage operationId: ${operationId}`);
  }
  const action = existing ? 'updated' : 'created';
  if (existing && existing.content_digest === metadata.contentDigest) {
    return unchangedWriteOutcome(db, root, existing, metadata, operationId);
  }

  const context = prepareWriteContext(
    root,
    db,
    input,
    metadata,
    operationId,
    action,
    revision,
    now,
    inject,
  );
  stageOperation(context);

  let metadataCommitted = false;
  try {
    replaceBody(context);
    commitMetadata(context);
    metadataCommitted = true;
    inject('after-metadata-commit');
    const checkFailed = checkCommitted(context);
    if (checkFailed) return checkFailed;
    inject('before-committed');
    withImmediateTransaction(db, () => setPhase(db, operationId, 'committed', now));
    inject('after-committed');
  } catch (error) {
    if (error instanceof SimulatedCrashError) throw error;
    return rollbackFailedWrite(context, metadataCommitted, error);
  }

  const cleanupFailed = cleanupOperation(context);
  if (cleanupFailed) return cleanupFailed;
  return writeOutcome(
    context,
    'committed',
    action === 'created' ? 'created-new-memory' : 'updated-existing-memory',
  );
}
