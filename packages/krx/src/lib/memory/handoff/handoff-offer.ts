import handoffOfferSchema from '../../../../../../template/skills/krx-harness/assets/schemas/handoff-offer.schema.json' with {
  type: 'json',
};
import { assertMatchesSchema, compileJsonSchema } from '../../schema/assert-json-schema.js';
import { readStorageBody } from '../storage/check/storage-check.js';
import type { SqliteConnection } from '../storage/driver/contracts.js';
import { parseBodyDocument } from '../storage/memory-digest.js';
import type { MemoryNamespace } from '../storage/memory-identity.js';
import { boundedAll } from '../storage/storage-db.js';
import { StorageFailureError } from '../storage/storage-errors.js';
import { type DocumentRow, readDocumentSources } from '../storage/storage-rows.js';
import { handoffCandidateWindowLimit, likeContains } from './handoff-candidates.js';
import {
  assertGeneration,
  HandoffClaimError,
  type HandoffOfferEntry,
  type HandoffOfferReport,
  maximumClaimGeneration,
  readHandoffClaimRow,
} from './handoff-claim-model.js';
import { assertHandoffSessionId, generatedHandoffSessionId } from './handoff-identity.js';

/** Document resolution and the non-consuming offer projection. */

const validateOfferReport = compileJsonSchema(handoffOfferSchema);

function parseJsonArray(value: string): string[] {
  const parsed: unknown = JSON.parse(value);
  return Array.isArray(parsed)
    ? parsed.filter((item): item is string => typeof item === 'string')
    : [];
}

interface HandoffDocumentIdentity {
  row: DocumentRow;
  sessionBase: string;
  generation: number;
}

/** Decode the workstream identity carried by relevance.workstreams/sessions. */
function documentIdentity(row: DocumentRow): HandoffDocumentIdentity | null {
  const workstreams = parseJsonArray(row.relevance_workstreams);
  const sessions = new Set(parseJsonArray(row.relevance_sessions));
  for (const sessionBase of workstreams) {
    try {
      assertHandoffSessionId(sessionBase);
    } catch {
      continue;
    }
    for (let generation = 1; generation <= maximumClaimGeneration; generation += 1) {
      if (sessions.has(generatedHandoffSessionId(sessionBase, generation))) {
        return { row, sessionBase, generation };
      }
    }
  }
  return null;
}

function activeHandoffDocuments(db: SqliteConnection, namespace: MemoryNamespace): DocumentRow[] {
  return boundedAll<DocumentRow>(
    db,
    `SELECT * FROM memory_documents
     WHERE namespace = ? AND type = 'handoff' AND status IN ('active', 'blocked')
     ORDER BY updated_at DESC, memory_id LIMIT 256`,
    [namespace],
  );
}

/**
 * Identity-first candidate query: the workstream (and optionally the derived
 * session id) is filtered in SQL before any window, so a target older than the
 * 256 most recently updated handoffs is still reachable.
 */
function targetedHandoffDocuments(
  db: SqliteConnection,
  namespace: MemoryNamespace,
  sessionBase: string,
  sessionId?: string,
): DocumentRow[] {
  const conditions = [
    'namespace = ?',
    "type = 'handoff'",
    "status IN ('active', 'blocked')",
    "relevance_workstreams LIKE ? ESCAPE '\\'",
  ];
  const params: string[] = [namespace, likeContains(sessionBase)];
  if (sessionId !== undefined) {
    conditions.push("relevance_sessions LIKE ? ESCAPE '\\'");
    params.push(likeContains(sessionId));
  }
  const rows = boundedAll<DocumentRow>(
    db,
    `SELECT * FROM memory_documents WHERE ${conditions.join(' AND ')}
     ORDER BY updated_at DESC, memory_id LIMIT ${handoffCandidateWindowLimit}`,
    params,
  );
  if (rows.length >= handoffCandidateWindowLimit) {
    throw new StorageFailureError(
      'storage-inconsistent',
      `Handoff resolution truncated: targeted candidates reached the ${handoffCandidateWindowLimit} row budget; completeness cannot be proven`,
    );
  }
  return rows;
}

/** Resolve the unique active handoff document bound to one workstream generation. */
export function resolveClaimableHandoff(
  db: SqliteConnection,
  namespace: MemoryNamespace,
  sessionBase: string,
  generation: number,
): DocumentRow {
  assertHandoffSessionId(sessionBase);
  assertGeneration(generation);
  const sessionId = generatedHandoffSessionId(sessionBase, generation);
  const matches = targetedHandoffDocuments(db, namespace, sessionBase, sessionId).filter((row) => {
    const sessions = parseJsonArray(row.relevance_sessions);
    const workstreams = parseJsonArray(row.relevance_workstreams);
    return sessions.includes(sessionId) && workstreams.includes(sessionBase);
  });
  if (matches.length === 0) {
    throw new HandoffClaimError(
      'handoff-not-found',
      `No active handoff for ${sessionBase} generation ${generation} in this scope`,
    );
  }
  if (matches.length > 1) {
    throw new HandoffClaimError(
      'handoff-ambiguous',
      `Multiple active handoffs for ${sessionBase} generation ${generation}: ${matches
        .map((row) => row.memory_id)
        .join(', ')}`,
    );
  }
  const match = matches[0];
  if (!match) {
    throw new HandoffClaimError('handoff-not-found', 'Handoff resolution lost its document');
  }
  return match;
}

/** Body release is identity-checked; only the owning mutation may call it. */
export function readClaimBody(root: string, row: DocumentRow): string {
  const content = readStorageBody(root, row.body_path);
  const parsed = parseBodyDocument(content, 'Handoff body');
  if (parsed.memoryId !== row.memory_id) {
    throw new StorageFailureError(
      'storage-inconsistent',
      `Handoff body identity drift for ${row.memory_id}`,
    );
  }
  return parsed.body;
}

function ageDays(updatedAt: string, now: string): number {
  const updated = Date.parse(updatedAt);
  const current = Date.parse(now);
  if (Number.isNaN(updated) || Number.isNaN(current) || current < updated) return 0;
  return Math.floor((current - updated) / 86_400_000);
}

/**
 * Non-consuming offer: identity/source/age/relevance only. Reads never create
 * claim rows and never expose the narrative body, title or summary.
 */
export function offerHandoffs(
  db: SqliteConnection,
  namespace: MemoryNamespace,
  now: string,
  { session }: { session?: string } = {},
): HandoffOfferReport {
  if (session !== undefined) assertHandoffSessionId(session);
  let rows: DocumentRow[];
  if (session !== undefined) {
    // Scoped offers resolve by workstream identity, never by the global window.
    rows = targetedHandoffDocuments(db, namespace, session);
  } else {
    const total = (
      db
        .prepare(
          `SELECT COUNT(*) AS total FROM memory_documents
           WHERE namespace = ? AND type = 'handoff' AND status IN ('active', 'blocked')`,
        )
        .get(namespace) as { total: number }
    ).total;
    if (total > handoffCandidateWindowLimit) {
      throw new StorageFailureError(
        'storage-inconsistent',
        `Handoff offer truncated: ${total} active handoffs exceed the ${handoffCandidateWindowLimit} offer window; query a specific workstream`,
      );
    }
    rows = activeHandoffDocuments(db, namespace);
  }
  const offers: HandoffOfferEntry[] = [];
  for (const row of rows) {
    const identity = documentIdentity(row);
    if (!identity) continue;
    if (session !== undefined && identity.sessionBase !== session) continue;
    const claim = readHandoffClaimRow(db, identity.sessionBase, identity.generation);
    const sourceRefs = readDocumentSources(db, row.memory_id);
    offers.push({
      memoryId: row.memory_id,
      sessionBase: identity.sessionBase,
      handoffGeneration: identity.generation,
      source: {
        sourceRefs,
        ...(row.source_project === null ? {} : { sourceProject: row.source_project }),
      },
      age: {
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        ageDays: ageDays(row.updated_at, now),
      },
      relevance: {
        paths: parseJsonArray(row.relevance_paths),
        workstreams: parseJsonArray(row.relevance_workstreams),
        sessions: parseJsonArray(row.relevance_sessions),
      },
      claimState: claim ? claim.state : null,
      offerable: !claim || claim.state === 'released',
    });
  }
  const report: HandoffOfferReport = {
    version: 1,
    schema: 'urn:krx-harness:schema:handoff-offer:v1',
    mode: 'read-only',
    sourceOfTruth: false,
    offers,
  };
  assertMatchesSchema('Handoff offer report', validateOfferReport, report);
  return report;
}
