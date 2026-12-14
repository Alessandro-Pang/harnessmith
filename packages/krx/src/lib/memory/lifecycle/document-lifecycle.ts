import { assertRuntimeCanMutate } from '../../../runtime.js';
import type { Io, Runtime } from '../../../types.js';
import { assertNoHighConfidenceSecret } from '../../security/secret-hygiene.js';
import type { SqliteConnection } from '../storage/driver/contracts.js';
import type { MemoryDocumentStatus } from '../storage/memory-digest.js';
import {
  addDocumentLinks,
  inboundDocumentLinks,
  type MemoryLinkInput,
  readDocumentLinks,
  readDocumentRow,
} from '../storage/storage-rows.js';
import { withStorageTransaction } from '../storage/storage-transaction.js';
import {
  commitLifecycleTransition,
  type DocumentLifecycleResult,
  requireScopedRow,
} from './document-lifecycle-shared.js';

export type { DocumentLifecycleResult } from './document-lifecycle-shared.js';

/**
 * Schema 2 document lifecycle (supersede / archive / close). Identity is the
 * stable `memoryId`; the body stays at its canonical identity path, so these
 * are status + link transitions through `writeValidated`, never file moves and
 * never a legacy Markdown rewrite. Archive/supersede are not privacy erasure.
 */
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
  const result = withStorageTransaction(runtime, scopeInput, ({ root, db, now, scope }) => {
    const source = requireScopedRow(db, memoryId, scope.namespace);
    const replacement = requireScopedRow(db, replacementId, scope.namespace);
    const reverseLink: MemoryLinkInput = { relation: 'supersedes', targetMemoryId: memoryId };
    const existingSupersededBy = readDocumentLinks(db, memoryId).find(
      (link) => link.relation === 'superseded-by',
    );
    if (source.status === 'superseded' && existingSupersededBy?.targetMemoryId === replacementId) {
      // Idempotent repeat: keep the revision and ensure the derived reverse
      // link exists without rewriting the body or content identity.
      addDocumentLinks(db, replacementId, [reverseLink]);
      return {
        version: 2 as const,
        action: 'unchanged' as const,
        memoryId,
        status: 'superseded' as const,
        contentDigest: source.content_digest,
        revision: source.revision,
        operationId: 'op_unchanged',
        reasonCode: 'unchanged-existing-memory' as const,
      };
    }
    assertSupersessionAcyclic(db, memoryId, replacementId);
    // The replacement must already be the current knowledge: a proposed, complete,
    // superseded, blocked or archived replacement would retire the source with
    // nothing active left to recall.
    if (replacement.status !== 'active') {
      throw new Error(
        `Memory supersession requires an active replacement: ${replacementId} is ${replacement.status}`,
      );
    }
    const links = [
      ...readDocumentLinks(db, memoryId).filter((link) => link.relation !== 'superseded-by'),
      { relation: 'superseded-by', targetMemoryId: replacementId } satisfies MemoryLinkInput,
    ];
    // Both directions commit in the same transaction as the source write: a
    // crash can never leave a one-sided supersession.
    return commitLifecycleTransition(root, db, source, 'superseded', now, links, [
      { memoryId: replacementId, links: [reverseLink] },
    ]);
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
  const result = withStorageTransaction(runtime, scopeInput, ({ root, db, now, scope }) => {
    const row = requireScopedRow(db, memoryId, scope.namespace);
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
    return commitLifecycleTransition(
      root,
      db,
      row,
      'archived',
      now,
      readDocumentLinks(db, memoryId),
    );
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
  const result = withStorageTransaction(runtime, scopeInput, ({ root, db, now, scope }) => {
    const row = requireScopedRow(db, memoryId, scope.namespace);
    const status = row.status as MemoryDocumentStatus;
    if (status === 'complete') {
      throw new Error(`Memory is already complete: ${memoryId}`);
    }
    if (!['active', 'blocked', 'proposed'].includes(status)) {
      throw new Error(`Memory with status ${status} cannot be closed: ${memoryId}`);
    }
    return commitLifecycleTransition(
      root,
      db,
      row,
      'complete',
      now,
      readDocumentLinks(db, memoryId),
    );
  });
  if (json) io.log(JSON.stringify(result, null, 2));
  else io.log(`closed ${result.memoryId} (${result.action})`);
  return result;
}

/**
 * Explicit user activation of a proposed record. Automatic capture never
 * activates durable memory; this typed lifecycle step is the only path from
 * `proposed` to `active` and requires the runtime mutation authorization.
 */
export function activateDocument(
  runtime: Runtime,
  scopeInput: string,
  memoryId: string,
  io: Io = console,
  { json = false }: { json?: boolean } = {},
): DocumentLifecycleResult {
  assertRuntimeCanMutate(runtime);
  assertNoHighConfidenceSecret([scopeInput, memoryId], 'Memory activation request');
  const result = withStorageTransaction(runtime, scopeInput, ({ root, db, now, scope }) => {
    const row = requireScopedRow(db, memoryId, scope.namespace);
    const status = row.status as MemoryDocumentStatus;
    if (status !== 'proposed') {
      throw new Error(`Memory with status ${status} cannot be activated: ${memoryId}`);
    }
    return commitLifecycleTransition(root, db, row, 'active', now, readDocumentLinks(db, memoryId));
  });
  if (json) io.log(JSON.stringify(result, null, 2));
  else io.log(`activated ${result.memoryId} (${result.action})`);
  return result;
}
