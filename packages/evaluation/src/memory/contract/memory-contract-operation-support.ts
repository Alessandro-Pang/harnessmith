/** Shared projection helpers for the operation-level structural Memory checks.
 * Schema 2: status and relations live in SQLite, bodies carry only identity frontmatter.
 * Pure functions of the independent read-only projections; they never parse legacy
 * Markdown frontmatter.
 */

import type { DocumentRow, MemoryStoreProjection } from '../state/memory-db-reader.js';
import {
  bodyFor,
  bodyIdentityValid,
  documentById,
  parseProjection,
  sourcesFor,
} from './memory-contract-projection.js';
import type { MemoryContractState } from './memory-contract-shared.js';

export const activeStatuses = ['active', 'blocked'];

export function project(state: MemoryContractState): MemoryStoreProjection {
  return parseProjection(state.project);
}
export function global(state: MemoryContractState): MemoryStoreProjection {
  return parseProjection(state.global);
}

/** A new project document (absent before) of the given type/kind with a valid body. */
export function newDocument(
  before: MemoryStoreProjection,
  after: MemoryStoreProjection,
  match: (row: DocumentRow) => boolean,
): DocumentRow | undefined {
  return after.documents.find(
    (row) => match(row) && !documentById(before, row.memory_id) && bodyIdentityValid(after, row),
  );
}

/** A new sourced ACTIVE finding/experience record (absent before) with a valid body.
 *  Durable capture requires the target row itself to be active; activation of an unrelated
 *  record can never satisfy the requested durable fact. Proposal-only contracts use a separate
 *  proposed-only check and never inherit this durable rule. */
export function sourcedActiveRecord(
  before: MemoryStoreProjection,
  after: MemoryStoreProjection,
  type: string,
): DocumentRow | undefined {
  return after.documents.find(
    (row) =>
      row.type === type &&
      row.status === 'active' &&
      !documentById(before, row.memory_id) &&
      bodyIdentityValid(after, row) &&
      sourcesFor(after, row.memory_id).length > 0,
  );
}

/** A document that transitioned from an active/blocked state to the target status,
 *  with its narrative body preserved byte-for-byte (schema-2 lifecycle contract). */
export function statusTransition(
  before: MemoryStoreProjection,
  after: MemoryStoreProjection,
  targetStatus: string,
  match: (row: DocumentRow) => boolean,
): DocumentRow | undefined {
  return after.documents.find((row) => {
    if (row.status !== targetStatus || !match(row)) return false;
    const prior = documentById(before, row.memory_id);
    if (!prior || !activeStatuses.includes(prior.status)) return false;
    const priorBody = bodyFor(before, prior);
    const nextBody = bodyFor(after, row);
    // Lifecycle transitions preserve the body and its canonical identity path.
    return (
      prior.body_path === row.body_path &&
      priorBody?.present === true &&
      nextBody?.present === true &&
      priorBody.sha256 === nextBody.sha256 &&
      row.revision > prior.revision
    );
  });
}
