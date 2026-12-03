import memoryProfileRecordSchema from '../../../../../../template/skills/krx-harness/assets/schemas/memory-profile-record.schema.json' with {
  type: 'json',
};
import { assertMatchesSchema, compileJsonSchema } from '../../schema/assert-json-schema.js';
import { rebuildCoreProjection } from '../storage/core-projection.js';
import type { SqliteConnection } from '../storage/driver/contracts.js';
import { profileContentDigest } from '../storage/memory-digest.js';
import { withImmediateTransaction } from '../storage/storage-db.js';
import { registeredDimension } from './dimension-registry.js';

const profileRecordValidator = compileJsonSchema(memoryProfileRecordSchema);

/**
 * Current profile lives entirely in `profile_entries` (WP2 T02-09): UNIQUE(key),
 * 32-entry capacity, explicit/high narrow channel, in-place reconcile, pause,
 * forget and CAS conflict. No `profile.md` is read or written.
 */
export const profileCapacity = 32;
const profileAutopilotSetting = 'profile-autopilot';

export interface ProfileEntryRow {
  key: string;
  value: string;
  evidence: 'explicit' | 'observed' | 'inferred';
  confidence: 'high' | 'medium' | 'low';
  source_ref: string;
  created_at: string;
  updated_at: string;
  content_digest: string;
  parent_content_digest: string | null;
  revision: number;
}

export interface ProfileReconcileInput {
  key: string;
  value: string;
  evidence: 'explicit' | 'observed' | 'inferred';
  confidence: 'high' | 'medium' | 'low';
  sourceRef: string;
  userDirected?: boolean;
  /** Optional CAS guard against the current entry digest. */
  expectedDigest?: string;
}

export type ProfileReconcileResult =
  | { action: 'created' | 'updated' | 'unchanged'; entry: ProfileEntryRow }
  | {
      action: 'blocked';
      reasonCode: 'not-explicit-high' | 'profile-paused' | 'capacity-blocked';
    }
  | { action: 'conflict'; reasonCode: 'conflict'; entry: ProfileEntryRow };

export function readProfileEntries(db: SqliteConnection): ProfileEntryRow[] {
  return db
    .prepare('SELECT * FROM profile_entries ORDER BY key LIMIT ?')
    .all(profileCapacity) as unknown as ProfileEntryRow[];
}

export function readProfileEntry(db: SqliteConnection, key: string): ProfileEntryRow | undefined {
  return db.prepare('SELECT * FROM profile_entries WHERE key = ? LIMIT 1').get(key) as
    | ProfileEntryRow
    | undefined;
}

export function profileAutopilotState(db: SqliteConnection): 'enabled' | 'paused' {
  const row = db
    .prepare('SELECT value FROM storage_settings WHERE key = ? LIMIT 1')
    .get(profileAutopilotSetting) as { value: string } | undefined;
  if (row === undefined || row.value === 'enabled') return 'enabled';
  if (row.value === 'paused') return 'paused';
  throw new Error('Invalid profile autopilot state in storage settings');
}

export function setProfileAutopilotState(
  db: SqliteConnection,
  state: 'enabled' | 'paused',
): 'updated' | 'unchanged' {
  const current = profileAutopilotState(db);
  if (current === state) return 'unchanged';
  withImmediateTransaction(db, () => {
    db.prepare(
      'INSERT INTO storage_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    ).run(profileAutopilotSetting, state);
  });
  return 'updated';
}

function assertProfileValue(value: string): string {
  const conclusion = value.trim();
  if (
    !conclusion ||
    conclusion.length > 200 ||
    conclusion.includes('|') ||
    /[\r\n]/.test(conclusion)
  ) {
    throw new Error('Profile conclusion must be a single line with 1-200 characters and no pipe');
  }
  return conclusion;
}

export function reconcileProfileEntry(
  db: SqliteConnection,
  input: ProfileReconcileInput,
  now: string,
): ProfileReconcileResult {
  registeredDimension(input.key);
  const value = assertProfileValue(input.value);
  if (input.evidence !== 'explicit' || input.confidence !== 'high') {
    return { action: 'blocked', reasonCode: 'not-explicit-high' };
  }
  if (profileAutopilotState(db) === 'paused' && !input.userDirected) {
    return { action: 'blocked', reasonCode: 'profile-paused' };
  }
  const existing = readProfileEntry(db, input.key);
  if (
    existing &&
    input.expectedDigest !== undefined &&
    existing.content_digest !== input.expectedDigest
  ) {
    return { action: 'conflict', reasonCode: 'conflict', entry: existing };
  }
  if (
    existing &&
    existing.value === value &&
    existing.evidence === input.evidence &&
    existing.confidence === input.confidence &&
    existing.source_ref === input.sourceRef
  ) {
    return { action: 'unchanged', entry: existing };
  }
  if (!existing) {
    const count = (
      db.prepare('SELECT COUNT(*) AS total FROM profile_entries').get() as { total: number }
    ).total;
    if (count >= profileCapacity) {
      return { action: 'blocked', reasonCode: 'capacity-blocked' };
    }
  }
  const createdAt = existing?.created_at ?? now;
  const revision = existing ? existing.revision + 1 : 1;
  const record = {
    schemaVersion: 2 as const,
    key: input.key,
    value,
    evidence: input.evidence,
    confidence: input.confidence,
    sourceRef: input.sourceRef,
    createdAt,
    updatedAt: now,
    revision,
    ...(existing ? { parentContentDigest: existing.content_digest } : {}),
  };
  const contentDigest = profileContentDigest(record);
  const { revision: _localRevision, ...portableRecord } = { ...record, contentDigest };
  assertMatchesSchema('Memory schema 2 profile record', profileRecordValidator, portableRecord);
  const entry: ProfileEntryRow = {
    key: input.key,
    value,
    evidence: input.evidence,
    confidence: input.confidence,
    source_ref: input.sourceRef,
    created_at: createdAt,
    updated_at: now,
    content_digest: contentDigest,
    parent_content_digest: existing?.content_digest ?? null,
    revision,
  };
  withImmediateTransaction(db, () => {
    db.prepare(
      `INSERT INTO profile_entries (
        key, value, evidence, confidence, source_ref, created_at, updated_at,
        content_digest, parent_content_digest, revision
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET
        value = excluded.value,
        evidence = excluded.evidence,
        confidence = excluded.confidence,
        source_ref = excluded.source_ref,
        updated_at = excluded.updated_at,
        content_digest = excluded.content_digest,
        parent_content_digest = excluded.parent_content_digest,
        revision = excluded.revision`,
    ).run(
      entry.key,
      entry.value,
      entry.evidence,
      entry.confidence,
      entry.source_ref,
      entry.created_at,
      entry.updated_at,
      entry.content_digest,
      entry.parent_content_digest,
      entry.revision,
    );
    rebuildCoreProjection(db, now);
  });
  return { action: existing ? 'updated' : 'created', entry };
}

/**
 * Authorized non-body tombstone data for a profile deletion. The backup
 * forget flow supplies it so sync/restore can never resurrect the key; the
 * value itself is never stored.
 */
export interface ProfileTombstoneAuthorization {
  controlId: string;
  proposalId: string;
  controlDigest: string;
  contentDigest: string;
  parentContentDigest: string | null;
  deletedAt: string;
}

export function forgetProfileEntry(
  db: SqliteConnection,
  key: string,
  now: string,
  tombstone?: ProfileTombstoneAuthorization,
): boolean {
  const existing = readProfileEntry(db, key);
  if (!existing) return false;
  withImmediateTransaction(db, () => {
    if (tombstone) {
      db.prepare(
        `INSERT INTO deletion_controls (
          control_id, namespace, memory_id, typed_identity, parent_content_digest,
          content_digest, deleted_at, proposal_id, control_digest
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(namespace, memory_id) DO UPDATE SET
          control_id = excluded.control_id,
          typed_identity = excluded.typed_identity,
          parent_content_digest = excluded.parent_content_digest,
          content_digest = excluded.content_digest,
          deleted_at = excluded.deleted_at,
          proposal_id = excluded.proposal_id,
          control_digest = excluded.control_digest`,
      ).run(
        tombstone.controlId,
        'global',
        key,
        '{"kind":"profile"}',
        tombstone.parentContentDigest,
        tombstone.contentDigest,
        tombstone.deletedAt,
        tombstone.proposalId,
        tombstone.controlDigest,
      );
    }
    db.prepare('DELETE FROM profile_entries WHERE key = ?').run(key);
    rebuildCoreProjection(db, now);
  });
  return true;
}
