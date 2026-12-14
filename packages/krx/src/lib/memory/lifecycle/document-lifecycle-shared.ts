import { readStorageBody } from '../storage/check/storage-check.js';
import type { SqliteConnection } from '../storage/driver/contracts.js';
import {
  type MemoryDocumentMetadata,
  type MemoryDocumentStatus,
  parseBodyDocument,
} from '../storage/memory-digest.js';
import type { MemoryNamespace } from '../storage/memory-identity.js';
import {
  type DocumentRow,
  type MemoryLinkInput,
  metadataWithSources,
  readDocumentRow,
} from '../storage/storage-rows.js';
import {
  type StorageWriteOutcome,
  writeValidatedDocument,
} from '../storage/write/write-validated.js';

/**
 * Shared schema 2 lifecycle transition plumbing. Identity is the stable
 * `memoryId`; the body stays at its canonical identity path, so transitions
 * are status + link writes through `writeValidated`, never file moves.
 */
export interface DocumentLifecycleResult {
  version: 2;
  action: StorageWriteOutcome['action'];
  memoryId: string;
  status: MemoryDocumentStatus;
  contentDigest: string;
  revision: number;
  operationId: string;
  reasonCode: StorageWriteOutcome['reasonCode'];
}

function requireRow(db: SqliteConnection, memoryId: string): DocumentRow {
  const row = readDocumentRow(db, memoryId);
  if (!row) throw new Error(`Unknown memory document: ${memoryId}`);
  return row;
}

/**
 * A scope is a containment boundary, not a row filter: `shared` resolves to the
 * global root filtered to `global:shared`, so a lifecycle mutation must never
 * reach a row outside the resolved namespace.
 */
export function requireScopedRow(
  db: SqliteConnection,
  memoryId: string,
  namespace: MemoryNamespace,
): DocumentRow {
  const row = requireRow(db, memoryId);
  if (row.namespace !== namespace) {
    throw new Error(`Memory ${memoryId} is outside the resolved ${namespace} scope`);
  }
  return row;
}

function updatedMetadata(
  db: SqliteConnection,
  row: DocumentRow,
  status: MemoryDocumentStatus,
  now: string,
): Omit<MemoryDocumentMetadata, 'contentDigest' | 'revision'> {
  const metadata = metadataWithSources(db, row);
  const { contentDigest: _digest, revision: _revision, ...rest } = metadata;
  return { ...rest, status, updatedAt: now };
}

export function commitLifecycleTransition(
  root: string,
  db: SqliteConnection,
  row: DocumentRow,
  status: MemoryDocumentStatus,
  now: string,
  links: readonly MemoryLinkInput[],
  relatedLinks: ReadonlyArray<{ memoryId: string; links: readonly MemoryLinkInput[] }> = [],
): DocumentLifecycleResult {
  const outcome = writeValidatedDocument(
    root,
    db,
    {
      metadata: updatedMetadata(db, row, status, now),
      body: readLifecycleBody(root, row),
      links,
      relatedLinks,
      expectedRevision: row.revision,
    },
    { now },
  );
  if (outcome.status !== 'committed') {
    throw new Error(`Memory lifecycle write did not commit: ${outcome.reasonCode}`);
  }
  return {
    version: 2,
    action: outcome.action,
    memoryId: row.memory_id,
    status,
    contentDigest: outcome.contentDigest,
    revision: outcome.revision,
    operationId: outcome.operationId,
    reasonCode: outcome.reasonCode,
  };
}

function readLifecycleBody(root: string, row: DocumentRow): string {
  // The lifecycle transition preserves the narrative body verbatim; only the
  // canonical metadata (status/updatedAt) changes.
  const content = readStorageBody(root, row.body_path);
  return parseBodyDocument(content, 'Memory lifecycle body').body;
}
