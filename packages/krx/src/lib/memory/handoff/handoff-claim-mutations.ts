import { rebuildCoreProjection } from '../storage/core-projection.js';
import type { SqliteConnection } from '../storage/driver/contracts.js';
import type { MemoryNamespace } from '../storage/memory-identity.js';
import { withImmediateTransaction } from '../storage/storage-db.js';
import { StorageFailureError } from '../storage/storage-errors.js';
import type { DocumentRow } from '../storage/storage-rows.js';
import {
  assertClaimId,
  assertGeneration,
  assertOwnerSession,
  type HandoffAcceptResult,
  HandoffClaimError,
  type HandoffClaimRow,
  newClaimId,
  readHandoffClaimRow,
  rowToRecord,
} from './handoff-claim-model.js';
import { assertHandoffSessionId } from './handoff-identity.js';
import { readClaimBody, resolveClaimableHandoff } from './handoff-offer.js';

/**
 * Claim mutations. Every function runs one BEGIN IMMEDIATE owning transaction
 * that re-checks owner/scope and rebuilds the derived Core together with the
 * claim change; the caller holds the workstream (Memory root) lock.
 */

export interface AcceptHandoffInput {
  session: string;
  generation: number;
  owner: string;
  claimId?: string;
}

export function requireClaimRow(
  db: SqliteConnection,
  session: string,
  generation: number,
): HandoffClaimRow {
  const row = readHandoffClaimRow(db, session, generation);
  if (!row) throw new StorageFailureError('storage-inconsistent', 'Handoff claim disappeared');
  return row;
}

/** Same-owner idempotent re-fetch after a lost response; never leaks to others. */
function refetchHeldClaim(
  root: string,
  document: DocumentRow,
  existing: HandoffClaimRow,
  input: AcceptHandoffInput,
): HandoffAcceptResult {
  if (existing.owner_session !== input.owner) {
    throw new HandoffClaimError(
      'claim-held',
      `Handoff ${input.session} generation ${input.generation} is held by another owner; manual release/reset required`,
    );
  }
  if (input.claimId !== undefined && input.claimId !== existing.claim_id) {
    throw new HandoffClaimError(
      'claim-id-conflict',
      'A different claimId cannot re-fetch an existing claim; reuse the stable claimId',
    );
  }
  return {
    action: 'unchanged',
    claim: rowToRecord(existing),
    reasonCode: 'claim-refetched',
    body: readClaimBody(root, document),
  };
}

/** CAS offered/released → accepted; the owner is checked in the same statement. */
function casToAccepted(
  db: SqliteConnection,
  document: DocumentRow,
  existing: HandoffClaimRow | undefined,
  input: AcceptHandoffInput,
  claimId: string,
  now: string,
): void {
  if (existing) {
    const updated = db
      .prepare(
        `UPDATE handoff_claims
         SET claim_id = ?, owner_session = ?, state = 'accepted', memory_id = ?,
             accepted_at = ?, acknowledged_at = NULL, released_at = NULL
         WHERE session_base = ? AND handoff_generation = ?
           AND state IN ('offered', 'released') AND owner_session = ?`,
      )
      .run(
        claimId,
        input.owner,
        document.memory_id,
        now,
        input.session,
        input.generation,
        existing.owner_session,
      );
    if (updated.changes !== 1) {
      throw new HandoffClaimError('claim-held', 'Handoff claim CAS lost to a concurrent owner');
    }
    return;
  }
  db.prepare(
    `INSERT INTO handoff_claims (
      claim_id, session_base, handoff_generation, owner_session, state, memory_id,
      accepted_at, acknowledged_at, released_at
    ) VALUES (?, ?, ?, ?, 'offered', ?, NULL, NULL, NULL)`,
  ).run(claimId, input.session, input.generation, input.owner, document.memory_id);
  const updated = db
    .prepare(
      `UPDATE handoff_claims
       SET state = 'accepted', accepted_at = ?
       WHERE claim_id = ? AND state = 'offered' AND owner_session = ?`,
    )
    .run(now, claimId, input.owner);
  if (updated.changes !== 1) {
    throw new HandoffClaimError('claim-held', 'Handoff claim CAS failed inside the transaction');
  }
}

/** Atomic accept; the body is released only to the owning session. */
export function acceptHandoff(
  root: string,
  db: SqliteConnection,
  namespace: MemoryNamespace,
  input: AcceptHandoffInput,
  now: string,
): HandoffAcceptResult {
  assertHandoffSessionId(input.session);
  assertGeneration(input.generation);
  assertOwnerSession(input.owner);
  if (input.claimId !== undefined) assertClaimId(input.claimId);
  const claimId = input.claimId ?? newClaimId();
  let result: HandoffAcceptResult | undefined;
  withImmediateTransaction(db, () => {
    // Scope and document re-check inside the owning transaction.
    const document = resolveClaimableHandoff(db, namespace, input.session, input.generation);
    const existing = readHandoffClaimRow(db, input.session, input.generation);
    if (existing && (existing.state === 'accepted' || existing.state === 'acknowledged')) {
      result = refetchHeldClaim(root, document, existing, input);
      return;
    }
    if (existing && existing.state === 'offered' && existing.owner_session !== input.owner) {
      throw new HandoffClaimError(
        'claim-held',
        `Handoff ${input.session} generation ${input.generation} has an open claim for another owner`,
      );
    }
    casToAccepted(db, document, existing, input, claimId, now);
    rebuildCoreProjection(db, now);
    result = {
      action: 'accepted',
      claim: rowToRecord(requireClaimRow(db, input.session, input.generation)),
      reasonCode: 'claim-accepted',
      body: readClaimBody(root, document),
    };
  });
  return result as HandoffAcceptResult;
}
