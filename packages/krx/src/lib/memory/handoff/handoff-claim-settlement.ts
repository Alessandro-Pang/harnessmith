import { rebuildCoreProjection } from '../storage/core-projection.js';
import type { SqliteConnection } from '../storage/driver/contracts.js';
import { withImmediateTransaction } from '../storage/storage-db.js';
import {
  assertClaimId,
  assertGeneration,
  assertOwnerSession,
  HandoffClaimError,
  type HandoffClaimMutation,
  readHandoffClaimRow,
  rowToRecord,
} from './handoff-claim-model.js';
import { requireClaimRow } from './handoff-claim-mutations.js';
import { assertHandoffSessionId } from './handoff-identity.js';

/** ack and manual release/reset: settlement of an accepted claim. */

export interface AckHandoffInput {
  session: string;
  generation: number;
  owner: string;
  claimId?: string;
}

export interface ReleaseHandoffInput {
  session: string;
  generation: number;
  /** Matching owner releases normally; any other release needs explicit reset. */
  owner?: string;
  reset?: boolean;
}
/** ack is written only after the recovery context confirmed delivery. */
export function ackHandoff(
  db: SqliteConnection,
  input: AckHandoffInput,
  now: string,
): HandoffClaimMutation {
  assertHandoffSessionId(input.session);
  assertGeneration(input.generation);
  assertOwnerSession(input.owner);
  if (input.claimId !== undefined) assertClaimId(input.claimId);
  let result: HandoffClaimMutation | undefined;
  withImmediateTransaction(db, () => {
    const existing = readHandoffClaimRow(db, input.session, input.generation);
    if (!existing) {
      throw new HandoffClaimError('claim-not-found', 'Handoff claim does not exist; accept first');
    }
    if (existing.owner_session !== input.owner) {
      throw new HandoffClaimError(
        'claim-owner-mismatch',
        'Only the owning session may acknowledge this handoff',
      );
    }
    if (input.claimId !== undefined && input.claimId !== existing.claim_id) {
      throw new HandoffClaimError(
        'claim-id-conflict',
        'ack claimId does not match the stable claim',
      );
    }
    if (existing.state === 'acknowledged') {
      result = { action: 'unchanged', claim: rowToRecord(existing), reasonCode: 'claim-unchanged' };
      return;
    }
    if (existing.state !== 'accepted') {
      throw new HandoffClaimError(
        'claim-state-invalid',
        `Cannot acknowledge a ${existing.state} claim`,
      );
    }
    const updated = db
      .prepare(
        `UPDATE handoff_claims SET state = 'acknowledged', acknowledged_at = ?
         WHERE session_base = ? AND handoff_generation = ? AND state = 'accepted' AND owner_session = ?`,
      )
      .run(now, input.session, input.generation, input.owner);
    if (updated.changes !== 1) {
      throw new HandoffClaimError('claim-owner-mismatch', 'Handoff ack CAS lost its owner');
    }
    rebuildCoreProjection(db, now);
    result = {
      action: 'acknowledged',
      claim: rowToRecord(requireClaimRow(db, input.session, input.generation)),
      reasonCode: 'claim-acknowledged',
    };
  });
  return result as HandoffClaimMutation;
}

/** Manual release/reset: the only path that lets a different owner take over. */
export function releaseHandoff(
  db: SqliteConnection,
  input: ReleaseHandoffInput,
  now: string,
): HandoffClaimMutation {
  assertHandoffSessionId(input.session);
  assertGeneration(input.generation);
  if (input.owner !== undefined) assertOwnerSession(input.owner);
  let result: HandoffClaimMutation | undefined;
  withImmediateTransaction(db, () => {
    const existing = readHandoffClaimRow(db, input.session, input.generation);
    if (!existing) {
      throw new HandoffClaimError('claim-not-found', 'Handoff claim does not exist');
    }
    const ownerMatches = input.owner !== undefined && input.owner === existing.owner_session;
    if (!ownerMatches && !input.reset) {
      throw new HandoffClaimError(
        input.owner === undefined ? 'release-confirmation-required' : 'claim-owner-mismatch',
        'Releasing another owner claim requires the matching owner or an explicit --reset',
      );
    }
    if (existing.state === 'released') {
      result = { action: 'unchanged', claim: rowToRecord(existing), reasonCode: 'claim-unchanged' };
      return;
    }
    const updated = db
      .prepare(
        `UPDATE handoff_claims SET state = 'released', released_at = ?
         WHERE session_base = ? AND handoff_generation = ? AND state <> 'released'`,
      )
      .run(now, input.session, input.generation);
    if (updated.changes !== 1) {
      throw new HandoffClaimError('claim-state-invalid', 'Handoff release CAS failed');
    }
    rebuildCoreProjection(db, now);
    result = {
      action: 'released',
      claim: rowToRecord(requireClaimRow(db, input.session, input.generation)),
      reasonCode: ownerMatches ? 'claim-released' : 'claim-reset',
    };
  });
  return result as HandoffClaimMutation;
}
