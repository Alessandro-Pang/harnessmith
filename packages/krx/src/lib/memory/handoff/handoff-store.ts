import { assertRuntimeCanMutate } from '../../../runtime.js';
import type { Io, Runtime } from '../../../types.js';
import { assertNoHighConfidenceSecret } from '../../security/secret-hygiene.js';
import type { SqliteConnection } from '../storage/driver/contracts.js';
import { bodySemanticDigest, emptyRelevance } from '../storage/memory-digest.js';
import { documentBodyPath, type MemoryNamespace, newMemoryId } from '../storage/memory-identity.js';
import type { DocumentRow } from '../storage/storage-rows.js';
import { withStorageTransaction } from '../storage/storage-transaction.js';
import {
  type DocumentWriteInput,
  type StorageWriteOutcome,
  writeValidatedDocument,
} from '../storage/write/write-validated.js';
import { workstreamHandoffCandidates } from './handoff-candidates.js';
import { maximumClaimGeneration } from './handoff-claim-model.js';
import { generatedHandoffSessionId } from './handoff-identity.js';
import {
  assertHandoffStorageOptions,
  type HandoffStorageOptions,
  renderHandoffStorageBody,
} from './handoff-store-options.js';

/**
 * Typed schema 2 handoff writer (WP6). Creates or updates the claimable
 * recovery snapshot inside the managed SQLite/Markdown storage through
 * writeValidated. It never touches Task state: the Task ledger stays the only
 * acceptance owner, and accept/ack of a claim cannot complete a Task.
 *
 * Generation rules follow the long-running task protocol: an active/blocked
 * generation is updated in place; the next generation is created only after no
 * active/blocked handoff remains for the workstream.
 */

export type { HandoffStorageOptions } from './handoff-store-options.js';

export interface HandoffStorageResult {
  version: 2;
  action: StorageWriteOutcome['action'];
  memoryId: string;
  sessionBase: string;
  handoffGeneration: number;
  sessionId: string;
  bodyPath: string;
  contentDigest: string;
  revision: number;
  status: StorageWriteOutcome['status'];
  reasonCode: StorageWriteOutcome['reasonCode'];
}

function parseJsonArray(value: string): string[] {
  const parsed: unknown = JSON.parse(value);
  return Array.isArray(parsed)
    ? parsed.filter((item): item is string => typeof item === 'string')
    : [];
}

interface WorkstreamHandoff {
  row: DocumentRow;
  generation: number;
}

function workstreamHandoffs(
  db: SqliteConnection,
  namespace: MemoryNamespace,
  sessionBase: string,
): WorkstreamHandoff[] {
  // Identity-first: the workstream is filtered in SQL before any window, so an
  // old generation beyond the 256 most recently updated handoffs is still
  // resolved; a candidate set at the budget fails closed in the helper.
  const rows = workstreamHandoffCandidates(db, namespace, sessionBase);
  const matches: WorkstreamHandoff[] = [];
  for (const row of rows) {
    if (!parseJsonArray(row.relevance_workstreams).includes(sessionBase)) continue;
    const sessions = new Set(parseJsonArray(row.relevance_sessions));
    for (let generation = 1; generation <= maximumClaimGeneration; generation += 1) {
      if (sessions.has(generatedHandoffSessionId(sessionBase, generation))) {
        matches.push({ row, generation });
        break;
      }
    }
  }
  return matches;
}

/**
 * Read-only Task binding contract. The Task store is a separate owner; the
 * command layer injects the reader so the Memory area never imports Task I/O.
 */
interface HandoffTaskBinding {
  status: string;
  nextAction: string;
}
export type HandoffTaskReader = (taskId: string) => HandoffTaskBinding;

/** Task binding is read-only: next must match, and the ledger is never modified. */
function boundSourceRefs(
  options: HandoffStorageOptions,
  readTaskBinding: HandoffTaskReader | undefined,
): string[] {
  const sourceRefs = [...new Set(options.sourceRefs ?? [])];
  if (!options.taskId) return sourceRefs;
  if (!readTaskBinding) {
    throw new Error('Handoff task binding requires an injected Task reader');
  }
  const task = readTaskBinding(options.taskId);
  if (['complete', 'superseded'].includes(task.status)) {
    throw new Error(`Cannot capture a handoff for closed task ${options.taskId}`);
  }
  if (options.next.trim() !== task.nextAction.trim()) {
    throw new Error(`Handoff next must match task ${options.taskId} nextAction`);
  }
  return [...new Set([...sourceRefs, `task:${options.taskId}`])];
}

function handoffWriteInput(args: {
  namespace: MemoryNamespace;
  memoryId: string;
  sessionId: string;
  body: string;
  sourceRefs: string[];
  status: 'active' | 'blocked';
  options: HandoffStorageOptions;
  target: WorkstreamHandoff | undefined;
  now: string;
}): DocumentWriteInput {
  const { namespace, memoryId, sessionId, body, sourceRefs, status, options, target, now } = args;
  return {
    metadata: {
      schemaVersion: 2,
      memoryId,
      type: 'handoff',
      kind: 'episode',
      status,
      title: options.title.trim(),
      summary: options.objective.trim().slice(0, 200),
      namespace,
      disclosure: 'project',
      relevance: {
        ...emptyRelevance(),
        paths: [...new Set(options.scope ?? [])],
        workstreams: [options.session],
        sessions: [sessionId],
      },
      retention: 'workstream',
      sourceRefs,
      createdAt: target ? target.row.created_at : now,
      updatedAt: now,
      bodyPath: documentBodyPath(namespace, memoryId),
      semanticDigest: bodySemanticDigest('episode', body),
    },
    body,
    writer: 'project',
    ...(target ? { expectedRevision: target.row.revision } : {}),
  };
}

/** Create or update the workstream's claimable handoff through writeValidated. */
export function captureHandoffStorage(
  runtime: Runtime,
  scopeInput: string,
  options: HandoffStorageOptions,
  io: Io = console,
  { readTaskBinding }: { readTaskBinding?: HandoffTaskReader } = {},
): HandoffStorageResult {
  assertRuntimeCanMutate(runtime);
  assertHandoffStorageOptions(options);
  assertNoHighConfidenceSecret(
    [
      scopeInput,
      options.session,
      options.title,
      options.objective,
      options.completed,
      options.next,
      options.facts ?? '',
      options.decisions ?? '',
      options.verification ?? '',
      options.open ?? '',
    ],
    'Memory handoff storage request',
  );
  const result = withStorageTransaction(runtime, scopeInput, ({ root, db, scope, now }) => {
    const existing = workstreamHandoffs(db, scope.namespace, options.session);
    const active = existing.filter(({ row }) => ['active', 'blocked'].includes(row.status));
    if (active.length > 1) {
      throw new Error(
        `Ambiguous active handoff generations for ${options.session}: ${active
          .map(({ row }) => row.memory_id)
          .join(', ')}`,
      );
    }
    const target = active[0];
    const generation = target
      ? target.generation
      : existing.reduce((max, entry) => Math.max(max, entry.generation), 0) + 1;
    const sessionId = generatedHandoffSessionId(options.session, generation);
    const memoryId = target ? target.row.memory_id : newMemoryId();
    const body = renderHandoffStorageBody(options);
    const status =
      options.status ?? (target ? (target.row.status as 'active' | 'blocked') : 'active');
    const outcome = writeValidatedDocument(
      root,
      db,
      handoffWriteInput({
        namespace: scope.namespace,
        memoryId,
        sessionId,
        body,
        sourceRefs: boundSourceRefs(options, readTaskBinding),
        status,
        options,
        target,
        now,
      }),
      { now },
    );
    if (outcome.status !== 'committed') {
      throw new Error(`Handoff storage write did not commit: ${outcome.reasonCode}`);
    }
    return {
      version: 2,
      action: outcome.action,
      memoryId,
      sessionBase: options.session,
      handoffGeneration: generation,
      sessionId,
      bodyPath: documentBodyPath(scope.namespace, memoryId),
      contentDigest: outcome.contentDigest,
      revision: outcome.revision,
      status: outcome.status,
      reasonCode: outcome.reasonCode,
    } satisfies HandoffStorageResult;
  });
  if (options.json) io.log(JSON.stringify(result, null, 2));
  else io.log(`${result.action} handoff ${result.sessionId}: ${result.memoryId}`);
  return result;
}
