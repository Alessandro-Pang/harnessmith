import { randomUUID } from 'node:crypto';
import handoffAcceptSchema from '../../../../../../template/skills/krx-harness/assets/schemas/handoff-accept.schema.json' with {
  type: 'json',
};
import { assertMatchesSchema, compileJsonSchema } from '../../schema/assert-json-schema.js';
import type { SqliteConnection } from '../storage/driver/contracts.js';

/**
 * WP6 handoff claim protocol (design §3.5, T06-01/02/03).
 *
 * - offer is non-consuming and read-only: identity, source, age and relevance
 *   only, never the narrative body;
 * - accept is an atomic CAS `offered → accepted` inside the workstream lock
 *   (the caller holds the Memory root lock; every mutation runs in one
 *   BEGIN IMMEDIATE transaction that re-checks owner/scope and rebuilds the
 *   derived Core in the same owning transaction);
 * - a stable claimId makes a lost response idempotently re-fetchable by the
 *   same owner; other owners can never read the body;
 * - ack is written only after the recovery context confirmed delivery;
 * - a crash between accept and ack recovers through the same owner; switching
 *   owners requires an explicit manual release/reset.
 *
 * No lease, fencing, timeout takeover or exactly-once claim is implemented.
 * accept never modifies Task state or the handoff document status.
 */

const claimIdPattern = /^claim_[a-f0-9]{32}$/;
export const maximumClaimGeneration = 4096;

type HandoffClaimState = 'offered' | 'accepted' | 'acknowledged' | 'released';

export type HandoffClaimFailureCode =
  | 'handoff-not-found'
  | 'handoff-ambiguous'
  | 'claim-held'
  | 'claim-owner-mismatch'
  | 'claim-id-conflict'
  | 'claim-state-invalid'
  | 'claim-not-found'
  | 'release-confirmation-required';

export class HandoffClaimError extends Error {
  constructor(
    readonly code: HandoffClaimFailureCode,
    message: string,
  ) {
    super(`${code}: ${message}`);
    this.name = 'HandoffClaimError';
  }
}

export interface HandoffClaimRecord {
  schemaVersion: 1;
  sessionBase: string;
  handoffGeneration: number;
  ownerSession: string;
  claimId: string;
  state: HandoffClaimState;
  memoryId: string | null;
  acceptedAt: string | null;
  acknowledgedAt: string | null;
  releasedAt: string | null;
}

export interface HandoffClaimRow {
  claim_id: string;
  session_base: string;
  handoff_generation: number;
  owner_session: string;
  state: HandoffClaimState;
  memory_id: string | null;
  accepted_at: string | null;
  acknowledged_at: string | null;
  released_at: string | null;
}

export interface HandoffOfferEntry {
  memoryId: string;
  sessionBase: string;
  handoffGeneration: number;
  source: { sourceRefs: string[]; sourceProject?: string };
  age: { createdAt: string; updatedAt: string; ageDays: number };
  relevance: { paths: string[]; workstreams: string[]; sessions: string[] };
  claimState: HandoffClaimState | null;
  offerable: boolean;
}

export interface HandoffOfferReport {
  version: 1;
  schema: 'urn:krx-harness:schema:handoff-offer:v1';
  mode: 'read-only';
  sourceOfTruth: false;
  offers: HandoffOfferEntry[];
}

export interface HandoffClaimMutation {
  action: 'accepted' | 'acknowledged' | 'released' | 'unchanged';
  claim: HandoffClaimRecord;
  reasonCode:
    | 'claim-accepted'
    | 'claim-refetched'
    | 'claim-acknowledged'
    | 'claim-released'
    | 'claim-reset'
    | 'claim-unchanged';
}

export interface HandoffAcceptResult extends HandoffClaimMutation {
  /** Narrative body is released only to the owning session. */
  body: string;
}

const validateAcceptRecord = compileJsonSchema(handoffAcceptSchema);

export function newClaimId(): string {
  return `claim_${randomUUID().replaceAll('-', '')}`;
}

export function assertClaimId(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !claimIdPattern.test(value)) {
    throw new Error(`Invalid claimId: ${String(value)}`);
  }
}

export function assertOwnerSession(value: unknown): asserts value is string {
  if (
    typeof value !== 'string' ||
    value.trim().length === 0 ||
    value.length > 200 ||
    /\r|\n/u.test(value)
  ) {
    throw new Error('Handoff owner session must be one bounded non-empty line');
  }
}

export function assertGeneration(value: unknown): asserts value is number {
  if (
    !Number.isSafeInteger(value) ||
    (value as number) < 1 ||
    (value as number) > maximumClaimGeneration
  ) {
    throw new Error(`Invalid handoff generation: ${String(value)}`);
  }
}

export function rowToRecord(row: HandoffClaimRow): HandoffClaimRecord {
  const record: HandoffClaimRecord = {
    schemaVersion: 1,
    sessionBase: row.session_base,
    handoffGeneration: row.handoff_generation,
    ownerSession: row.owner_session,
    claimId: row.claim_id,
    state: row.state,
    memoryId: row.memory_id,
    acceptedAt: row.accepted_at,
    acknowledgedAt: row.acknowledged_at,
    releasedAt: row.released_at,
  };
  assertMatchesSchema('Handoff accept record', validateAcceptRecord, record);
  return record;
}

export function readHandoffClaimRow(
  db: SqliteConnection,
  sessionBase: string,
  generation: number,
): HandoffClaimRow | undefined {
  return db
    .prepare(
      'SELECT * FROM handoff_claims WHERE session_base = ? AND handoff_generation = ? LIMIT 1',
    )
    .get(sessionBase, generation) as HandoffClaimRow | undefined;
}

export function readHandoffClaimRecord(
  db: SqliteConnection,
  sessionBase: string,
  generation: number,
): HandoffClaimRecord | null {
  const row = readHandoffClaimRow(db, sessionBase, generation);
  return row ? rowToRecord(row) : null;
}
