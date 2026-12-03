import { existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { atomicWrite } from '@kyrbis/shared/filesystem/atomic-write';
import { assertSafePath } from '@kyrbis/shared/filesystem/path';
import { committedCoreReachabilityIssues, rebuildCoreProjection } from '../core-projection.js';
import type { SqliteConnection } from '../driver/contracts.js';
import { type MemoryDocumentMetadata, renderBodyDocument } from '../memory-digest.js';
import { documentConsistencyIssues, readStorageBody } from '../storage-body.js';
import { withImmediateTransaction } from '../storage-db.js';
import {
  assertManagedRegularFile,
  fsyncDirectory,
  fsyncFile,
  storageDirectoryMode,
  storageFileMode,
} from '../storage-layout.js';
import {
  addDocumentLinks,
  type MemoryLinkInput,
  replaceDocumentLinks,
  replaceDocumentSources,
  upsertDocumentRow,
} from '../storage-rows.js';
import {
  type FaultPoint,
  SimulatedCrashError,
  type StorageOperationRow,
  setPhase,
} from './write-journal.js';

export interface StorageWriteOutcome {
  status: 'committed' | 'rolled-back' | 'committed-but-check-failed' | 'committed-cleanup-required';
  action: 'created' | 'updated' | 'unchanged';
  operationId: string;
  memoryId: string;
  contentDigest: string;
  revision: number;
  reasonCode:
    | 'created-new-memory'
    | 'updated-existing-memory'
    | 'unchanged-existing-memory'
    | 'rolled-back-before-metadata-commit'
    | 'committed-but-check-failed'
    | 'committed-cleanup-required';
  durability: 'full' | 'degraded';
}

/** Shared state for one phased write; helpers mutate only durability. */
export interface WriteContext {
  root: string;
  db: SqliteConnection;
  metadata: MemoryDocumentMetadata;
  body: string;
  links: readonly MemoryLinkInput[];
  relatedLinks: ReadonlyArray<{ memoryId: string; links: readonly MemoryLinkInput[] }>;
  operation: StorageOperationRow;
  action: 'created' | 'updated';
  revision: number;
  now: string;
  inject: (point: FaultPoint) => void;
  durability: 'full' | 'degraded';
}

export function writeOutcome(
  context: WriteContext,
  status: StorageWriteOutcome['status'],
  reasonCode: StorageWriteOutcome['reasonCode'],
): StorageWriteOutcome {
  return {
    status,
    action: context.action,
    operationId: context.operation.operation_id,
    memoryId: context.metadata.memoryId,
    contentDigest: context.metadata.contentDigest,
    revision: context.revision,
    reasonCode,
    durability: context.durability,
  };
}

function degrade(context: WriteContext, ok: boolean): void {
  if (!ok) context.durability = 'degraded';
}

/** Register the operation, then stage the rendered body and capture the pre-image. */
export function stageOperation(context: WriteContext): void {
  const { root, db, metadata, operation } = context;
  const stagingAbs = join(root, operation.staging_path);
  const preimageAbs = operation.preimage_path ? join(root, operation.preimage_path) : null;
  const bodyAbs = join(root, metadata.bodyPath);
  const rendered = renderBodyDocument(metadata.memoryId, context.body);
  // Journal first: every persisted staging/pre-image file must belong to a
  // registered operation, so a crash at any later point stays recoverable
  // through the recorded operation instead of leaving unregistered residue.
  context.inject('before-journal');
  withImmediateTransaction(db, () => {
    db.prepare(
      `INSERT INTO storage_operations (
        operation_id, phase, memory_id, namespace, body_path, staging_path, preimage_path,
        preimage_existed, content_digest, body_file_digest, expected_revision, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      operation.operation_id,
      operation.phase,
      operation.memory_id,
      operation.namespace,
      operation.body_path,
      operation.staging_path,
      operation.preimage_path,
      operation.preimage_existed,
      operation.content_digest,
      operation.body_file_digest,
      operation.expected_revision,
      operation.created_at,
      operation.updated_at,
    );
  });
  context.inject('after-journal');
  atomicWrite(stagingAbs, rendered, storageFileMode);
  fsyncFile(stagingAbs);
  degrade(context, fsyncDirectory(dirname(stagingAbs)));
  context.inject('after-staging');
  if (operation.preimage_existed === 1 && preimageAbs) {
    assertManagedRegularFile(root, bodyAbs, 'Memory write pre-image target');
    const preimage = readStorageBody(root, metadata.bodyPath);
    atomicWrite(preimageAbs, preimage, storageFileMode);
    fsyncFile(preimageAbs);
    degrade(context, fsyncDirectory(dirname(preimageAbs)));
  }
  context.inject('after-prepared');
}

/** Rename the staged body into place and record the body-replaced phase. */
export function replaceBody(context: WriteContext): void {
  const { root, db, metadata, operation, now } = context;
  const stagingAbs = join(root, operation.staging_path);
  const bodyAbs = join(root, metadata.bodyPath);
  context.inject('before-rename');
  const bodyDirectory = dirname(bodyAbs);
  assertSafePath(root, bodyDirectory);
  if (!existsSync(bodyDirectory)) {
    mkdirSync(bodyDirectory, { recursive: true, mode: storageDirectoryMode });
    degrade(context, fsyncDirectory(dirname(bodyDirectory)));
  }
  renameSync(stagingAbs, bodyAbs);
  degrade(context, fsyncDirectory(dirname(bodyAbs)));
  degrade(context, fsyncDirectory(join(root, 'content')));
  context.inject('after-rename');
  withImmediateTransaction(db, () => setPhase(db, operation.operation_id, 'body-replaced', now));
}

/** The metadata commit is the rollback boundary; after it only roll-forward. */
export function commitMetadata(context: WriteContext): void {
  const { db, metadata, links, relatedLinks, operation, now } = context;
  context.inject('before-metadata-commit');
  withImmediateTransaction(db, () => {
    upsertDocumentRow(db, metadata);
    replaceDocumentSources(db, metadata.memoryId, metadata.sourceRefs, metadata.sourceProject);
    replaceDocumentLinks(db, metadata.memoryId, links);
    for (const related of relatedLinks) {
      addDocumentLinks(db, related.memoryId, related.links);
    }
    rebuildCoreProjection(db, now);
    setPhase(db, operation.operation_id, 'metadata-committed', now);
  });
}

/** Post-commit consistency check; a failure keeps the committed scene intact. */
export function checkCommitted(context: WriteContext): StorageWriteOutcome | undefined {
  const { db, root, metadata } = context;
  let checkIssues: string[];
  try {
    checkIssues = documentConsistencyIssues(db, root, metadata.memoryId);
    checkIssues.push(...committedCoreReachabilityIssues(db, metadata.memoryId, metadata.status));
    context.inject('check');
  } catch (error) {
    if (error instanceof SimulatedCrashError) throw error;
    return writeOutcome(context, 'committed-but-check-failed', 'committed-but-check-failed');
  }
  if (checkIssues.length > 0) {
    return writeOutcome(context, 'committed-but-check-failed', 'committed-but-check-failed');
  }
  return undefined;
}

/** Remove staging/pre-image residue; failure stays recoverable, never silent. */
export function cleanupOperation(context: WriteContext): StorageWriteOutcome | undefined {
  const { root, operation } = context;
  const stagingAbs = join(root, operation.staging_path);
  const preimageAbs = operation.preimage_path ? join(root, operation.preimage_path) : null;
  try {
    context.inject('cleanup');
    for (const path of [stagingAbs, ...(preimageAbs ? [preimageAbs] : [])]) {
      if (existsSync(path)) {
        assertManagedRegularFile(root, path, 'Storage cleanup target');
        rmSync(path);
      }
    }
    if (existsSync(stagingAbs) || (preimageAbs && existsSync(preimageAbs))) {
      throw new Error('Storage cleanup verification failed');
    }
    degrade(context, fsyncDirectory(join(root, 'staging')));
    degrade(context, fsyncDirectory(join(root, 'recovery')));
  } catch (error) {
    if (error instanceof SimulatedCrashError) throw error;
    return writeOutcome(context, 'committed-cleanup-required', 'committed-cleanup-required');
  }
  return undefined;
}
