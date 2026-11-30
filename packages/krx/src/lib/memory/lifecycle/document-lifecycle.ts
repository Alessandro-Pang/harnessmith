import { assertRuntimeCanMutate } from '../../../runtime.js';
import type { Io, Runtime } from '../../../types.js';
import { assertNoHighConfidenceSecret } from '../../security/secret-hygiene.js';
import { readStorageBody } from '../storage/check/storage-check.js';
import type { SqliteConnection } from '../storage/driver/contracts.js';
import {
  type MemoryDocumentMetadata,
  type MemoryDocumentStatus,
  parseBodyDocument,
} from '../storage/memory-digest.js';
import {
  addDocumentLinks,
  type DocumentRow,
  inboundDocumentLinks,
  type MemoryLinkInput,
  metadataWithSources,
  readDocumentLinks,
  readDocumentRow,
} from '../storage/storage-rows.js';
import { withStorageTransaction } from '../storage/storage-transaction.js';
import {
  type StorageWriteOutcome,
  writeValidatedDocument,
} from '../storage/write/write-validated.js';

/**
 * Schema 2 document lifecycle (supersede / archive / close). Identity is the
 * stable `memoryId`; the body stays at its canonical identity path, so these
 * are status + link transitions through `writeValidated`, never file moves and
 * never a legacy Markdown rewrite. Archive/supersede are not privacy erasure.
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

function commit(
  root: string,
  db: SqliteConnection,
  row: DocumentRow,
  status: MemoryDocumentStatus,
  now: string,
  links: readonly MemoryLinkInput[],
): DocumentLifecycleResult {
  const outcome = writeValidatedDocument(
    root,
    db,
    {
      metadata: updatedMetadata(db, row, status, now),
      body: readBody(root, row),
      links,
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

function readBody(root: string, row: DocumentRow): string {
  // The lifecycle transition preserves the narrative body verbatim; only the
  // canonical metadata (status/updatedAt) changes.
  const content = readStorageBody(root, row.body_path);
  return parseBodyDocument(content, 'Memory lifecycle body').body;
}

function assertSupersessionAcyclic(
  db: SqliteConnection,
  source: string,
  replacement: string,
): void {
  const visited = new Set<string>();
  let current = replacement;
  for (;;) {
    if (current === source) throw new Error('Memory supersession would create a cycle');
    if (visited.has(current)) {
      throw new Error('Replacement memory already belongs to a supersession cycle');
    }
    visited.add(current);
    const next = readDocumentLinks(db, current).find((link) => link.relation === 'superseded-by');
    if (!next) return;
    current = next.targetMemoryId;
  }
}

export function supersedeDocument(
  runtime: Runtime,
  scopeInput: string,
  memoryId: string,
  replacementId: string,
  io: Io = console,
  { json = false }: { json?: boolean } = {},
): DocumentLifecycleResult {
  assertRuntimeCanMutate(runtime);
  assertNoHighConfidenceSecret(
    [scopeInput, memoryId, replacementId],
    'Memory supersession request',
  );
  if (memoryId === replacementId) throw new Error('Memory cannot supersede itself');
  const result = withStorageTransaction(runtime, scopeInput, ({ root, db, now }) => {
    const source = requireRow(db, memoryId);
    requireRow(db, replacementId);
    if (source.namespace !== readDocumentRow(db, replacementId)?.namespace) {
      throw new Error('Memory supersession requires the same namespace');
    }
    assertSupersessionAcyclic(db, memoryId, replacementId);
    const links = [
      ...readDocumentLinks(db, memoryId).filter((link) => link.relation !== 'superseded-by'),
      { relation: 'superseded-by', targetMemoryId: replacementId } satisfies MemoryLinkInput,
    ];
    const committed = commit(root, db, source, 'superseded', now, links);
    // Reverse link on the replacement is derived relational data; it does not
    // change the replacement's body or content identity.
    addDocumentLinks(db, replacementId, [{ relation: 'supersedes', targetMemoryId: memoryId }]);
    return committed;
  });
  if (json) io.log(JSON.stringify(result, null, 2));
  else io.log(`superseded ${result.memoryId} (${result.action})`);
  return result;
}

const archivableStatuses: readonly MemoryDocumentStatus[] = [
  'complete',
  'superseded',
  'active',
  'blocked',
];

export function archiveDocument(
  runtime: Runtime,
  scopeInput: string,
  memoryId: string,
  { force = false }: { force?: boolean } = {},
  io: Io = console,
  { json = false }: { json?: boolean } = {},
): DocumentLifecycleResult {
  assertRuntimeCanMutate(runtime);
  assertNoHighConfidenceSecret([scopeInput, memoryId], 'Memory archive request');
  const result = withStorageTransaction(runtime, scopeInput, ({ root, db, now }) => {
    const row = requireRow(db, memoryId);
    const status = row.status as MemoryDocumentStatus;
    if (status === 'archived') throw new Error(`Memory is already archived: ${memoryId}`);
    if (['active', 'blocked'].includes(status) && !force) {
      throw new Error(`Archiving ${status} memory requires --force: ${memoryId}`);
    }
    if (!archivableStatuses.includes(status)) {
      throw new Error(`Memory with status ${status} cannot be archived: ${memoryId}`);
    }
    const inbound = inboundDocumentLinks(db, memoryId).filter(({ sourceMemoryId }) => {
      const sourceRow = readDocumentRow(db, sourceMemoryId);
      return sourceRow && ['active', 'blocked'].includes(sourceRow.status);
    });
    if (inbound.length > 0) {
      throw new Error(
        `Memory is still referenced; update memory references before archiving: ${inbound
          .map(({ sourceMemoryId }) => sourceMemoryId)
          .join(', ')}`,
      );
    }
    return commit(root, db, row, 'archived', now, readDocumentLinks(db, memoryId));
  });
  if (json) io.log(JSON.stringify(result, null, 2));
  else io.log(`archived ${result.memoryId} (${result.action})`);
  return result;
}

export function closeDocument(
  runtime: Runtime,
  scopeInput: string,
  memoryId: string,
  io: Io = console,
  { json = false }: { json?: boolean } = {},
): DocumentLifecycleResult {
  assertRuntimeCanMutate(runtime);
  assertNoHighConfidenceSecret([scopeInput, memoryId], 'Memory close request');
  const result = withStorageTransaction(runtime, scopeInput, ({ root, db, now }) => {
    const row = requireRow(db, memoryId);
    const status = row.status as MemoryDocumentStatus;
    if (status === 'complete') {
      throw new Error(`Memory is already complete: ${memoryId}`);
    }
    if (!['active', 'blocked', 'proposed'].includes(status)) {
      throw new Error(`Memory with status ${status} cannot be closed: ${memoryId}`);
    }
    return commit(root, db, row, 'complete', now, readDocumentLinks(db, memoryId));
  });
  if (json) io.log(JSON.stringify(result, null, 2));
  else io.log(`closed ${result.memoryId} (${result.action})`);
  return result;
}
