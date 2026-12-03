/** Durable digest views over the read-only schema-2 store projection.
 * - `durableStateFiles`: a stable identity→digest map of durable records used for
 *   before/after transition classification. Diagnostic/volatile tables
 *   (`capture_events`, `storage_operations`) and the rebuildable Core projection
 *   timestamps are excluded so read-only turns that only append capture diagnostics
 *   do not masquerade as durable writes.
 * - `dbProjectionFiles`: canonical JSON row projections consumed by the semantic
 *   contract oracle (and re-read by the independent scorer from saved evidence).
 */
import { createHash } from 'node:crypto';
import type {
  BodyObservation,
  DocumentRow,
  MemoryStoreProjection,
  ProfileRow,
} from './memory-db-rows.js';

export function sha256Hex(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}

/** Deterministic canonical JSON: object keys sorted recursively; arrays keep order. */
function canonicalJson(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}
function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) out[key] = sortKeys(record[key]);
    return out;
  }
  return value;
}

function documentDurableRecord(row: DocumentRow, body: BodyObservation | undefined) {
  return {
    namespace: row.namespace,
    type: row.type,
    kind: row.kind,
    status: row.status,
    title: row.title,
    disclosure: row.disclosure,
    retention: row.retention,
    source_project: row.source_project,
    fact_class: row.fact_class,
    semantic_digest: row.semantic_digest,
    content_digest: row.content_digest,
    body_path: row.body_path,
    body_sha256: body?.present ? body.sha256 : null,
  };
}
function profileDurableRecord(row: ProfileRow) {
  return {
    value: row.value,
    evidence: row.evidence,
    confidence: row.confidence,
    source_ref: row.source_ref,
    content_digest: row.content_digest,
  };
}

/**
 * Stable durable identity→digest map. Excludes diagnostic tables and volatile
 * timestamps so capture-diagnostics-only turns compare equal. Values are sha256
 * digests so the saved state satisfies the scorer's digest shape contract.
 */
export function durableStateFiles(
  projection: MemoryStoreProjection,
  prefix: string,
): Record<string, string> {
  const files: Record<string, string> = {};
  const put = (key: string, value: unknown) => {
    files[`${prefix}/${key}`] = sha256Hex(canonicalJson(value));
  };
  // Proposal records are not active durable facts; they are asserted separately by
  // the semantic contract oracle. Excluding them (and their sources/links) keeps a
  // proposal-only turn from masquerading as a durable write in transition scoring.
  const proposedIds = new Set(
    projection.documents.filter((row) => row.status === 'proposed').map((row) => row.memory_id),
  );
  for (const row of projection.documents) {
    if (proposedIds.has(row.memory_id)) continue;
    put(`doc/${row.memory_id}`, documentDurableRecord(row, projection.bodies[row.body_path]));
  }
  for (const row of projection.profile) put(`profile/${row.key}`, profileDurableRecord(row));
  for (const row of projection.links) {
    if (proposedIds.has(row.source_memory_id) || proposedIds.has(row.target_memory_id)) continue;
    put(`link/${row.source_memory_id}/${row.target_memory_id}/${row.relation}`, row);
  }
  for (const row of projection.sources) {
    if (proposedIds.has(row.memory_id)) continue;
    put(`source/${row.memory_id}/${row.source_ref}`, {
      source_project: row.source_project,
      anchor_digest: row.anchor_digest,
    });
  }
  for (const row of projection.settings) put(`setting/${row.key}`, row.value);
  for (const row of projection.deletionControls) put(`deletion/${row.memory_id}`, row);
  for (const row of projection.handoffClaims) put(`handoff-claim/${row.claim_id}`, row);
  return files;
}

/** Canonical full-row projections for the semantic contract oracle. */
export function dbProjectionFiles(projection: MemoryStoreProjection): Record<string, string> {
  return {
    '__db__/memory_documents.json': canonicalJson(projection.documents),
    '__db__/memory_sources.json': canonicalJson(projection.sources),
    '__db__/memory_links.json': canonicalJson(projection.links),
    '__db__/profile_entries.json': canonicalJson(projection.profile),
    '__db__/core_entries.json': canonicalJson(projection.core),
    '__db__/capture_events.json': canonicalJson(projection.captureEvents),
    '__db__/storage_settings.json': canonicalJson(projection.settings),
    '__db__/handoff_claims.json': canonicalJson(projection.handoffClaims),
    '__db__/deletion_controls.json': canonicalJson(projection.deletionControls),
    '__db__/storage_operations.json': canonicalJson(projection.storageOperations),
    '__db__/bodies.json': canonicalJson(projection.bodies),
    '__layout__/symlinks.json': canonicalJson(projection.layoutSymlinks),
  };
}
