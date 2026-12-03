import { createHash } from 'node:crypto';
import type { SqliteConnection } from '../../memory/storage/driver/contracts.js';
import { withImmediateTransaction } from '../../memory/storage/storage-db.js';
import type { DeletionControlEntry } from '../bundle/backup-contract.js';
import type { SyncControlsProposal } from './sync-contract.js';
import { triggerSyncTestFault } from './sync-test-faults.js';

/**
 * Deletion-control ingestion (design §3.6.3, WP7 T07-04). Tombstones are
 * non-body records in `deletion_controls`, written in one independent SQLite
 * transaction and verified before any Memory record apply. Ingestion is
 * idempotent for the same deletion version (namespace + memoryId +
 * contentDigest), regardless of which control file carried it; a different
 * deletion version for the same identity is an explicit deletion-conflict,
 * never a sequential overwrite. Rejected record apply never rolls an ingested
 * control back. Profile tombstones use the stable dimension key as memory_id
 * under the global namespace with a profile typed-identity marker.
 */
export interface ControlIngestionResult {
  status: 'ingested' | 'already-ingested';
  controlDigest: string;
  inserted: number;
  unchanged: number;
}

interface DeletionControlRow {
  control_id: string;
  namespace: string;
  memory_id: string;
  typed_identity: string;
  parent_content_digest: string | null;
  content_digest: string;
  deleted_at: string;
  proposal_id: string;
  control_digest: string;
}

export function controlIdFor(
  entry: Pick<DeletionControlEntry, 'namespace' | 'memoryId' | 'contentDigest'>,
): string {
  const digest = createHash('sha256')
    .update(`${entry.namespace}|${entry.memoryId}|${entry.contentDigest}`)
    .digest('hex');
  return `ctl_${digest.slice(0, 32)}`;
}

/** Typed-identity marker distinguishing profile tombstones from record rows. */
const profileControlIdentityMarker = '{"kind":"profile"}';

export function isProfileControlIdentity(typedIdentityJson: string): boolean {
  try {
    const parsed = JSON.parse(typedIdentityJson) as { kind?: string };
    return parsed.kind === 'profile';
  } catch {
    return false;
  }
}

export function readDeletionControl(
  db: SqliteConnection,
  namespace: string,
  memoryId: string,
): DeletionControlRow | undefined {
  return db
    .prepare('SELECT * FROM deletion_controls WHERE namespace = ? AND memory_id = ? LIMIT 1')
    .get(namespace, memoryId) as DeletionControlRow | undefined;
}

/** Read-only ingestion state used by the plan to label the controls stage. */
export function controlsAlreadyIngested(
  db: SqliteConnection,
  controls: SyncControlsProposal,
): boolean {
  if (controls.entries.length === 0 && controls.profileEntries.length === 0) return true;
  return (
    controls.entries.every((entry) => {
      const row = readDeletionControl(db, entry.namespace, entry.memoryId);
      return row !== undefined && row.content_digest === entry.contentDigest;
    }) &&
    controls.profileEntries.every((entry) => {
      const row = readDeletionControl(db, 'global', entry.key);
      return row !== undefined && row.content_digest === entry.contentDigest;
    })
  );
}

/**
 * Identities whose local tombstone already carries a different deletion
 * version. The plan names these as deletion-conflict before any apply;
 * ingestion itself also fails closed so a stale proposal can never overwrite
 * a tombstone.
 */
export function deletionControlVersionConflicts(
  db: SqliteConnection,
  controls: SyncControlsProposal,
): string[] {
  const conflicts: string[] = [];
  for (const entry of controls.entries) {
    const row = readDeletionControl(db, entry.namespace, entry.memoryId);
    if (row !== undefined && row.content_digest !== entry.contentDigest) {
      conflicts.push(`${entry.namespace}|${entry.memoryId}`);
    }
  }
  for (const entry of controls.profileEntries) {
    const row = readDeletionControl(db, 'global', entry.key);
    if (row !== undefined && row.content_digest !== entry.contentDigest) {
      conflicts.push(`global|${entry.key}`);
    }
  }
  return conflicts;
}

export function ingestDeletionControls(
  db: SqliteConnection,
  proposalId: string,
  controls: SyncControlsProposal,
): ControlIngestionResult {
  triggerSyncTestFault('control-ingestion');
  let inserted = 0;
  let unchanged = 0;
  // One independent transaction: either every tombstone is durable and
  // verified, or none is; no half-ingested control file can survive.
  withImmediateTransaction(db, () => {
    const upsert = db.prepare(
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
    );
    for (const entry of controls.entries) {
      const existing = readDeletionControl(db, entry.namespace, entry.memoryId);
      if (existing && existing.content_digest === entry.contentDigest) {
        // Same deletion version: idempotent, the original row is never
        // overwritten (proposal/control-file identity stays authoritative).
        unchanged += 1;
        continue;
      }
      if (existing) {
        throw new Error(
          `Deletion control version conflict (deletion-conflict): ${entry.namespace}/${entry.memoryId} already tombstoned at a different contentDigest`,
        );
      }
      upsert.run(
        controlIdFor(entry),
        entry.namespace,
        entry.memoryId,
        JSON.stringify(entry.typedIdentity),
        entry.parentContentDigest ?? null,
        entry.contentDigest,
        entry.deletedAt,
        proposalId,
        controls.controlDigest,
      );
      inserted += 1;
    }
    for (const entry of controls.profileEntries) {
      const existing = readDeletionControl(db, 'global', entry.key);
      if (existing && existing.content_digest === entry.contentDigest) {
        unchanged += 1;
        continue;
      }
      if (existing) {
        throw new Error(
          `Deletion control version conflict (deletion-conflict): global/${entry.key} already tombstoned at a different contentDigest`,
        );
      }
      upsert.run(
        controlIdFor({
          namespace: 'global',
          memoryId: entry.key,
          contentDigest: entry.contentDigest,
        }),
        'global',
        entry.key,
        profileControlIdentityMarker,
        entry.parentContentDigest ?? null,
        entry.contentDigest,
        entry.deletedAt,
        proposalId,
        controls.controlDigest,
      );
      inserted += 1;
    }
    for (const entry of controls.entries) {
      const row = readDeletionControl(db, entry.namespace, entry.memoryId);
      if (!row || row.content_digest !== entry.contentDigest) {
        throw new Error(`Deletion control ingestion verification failed: ${entry.memoryId}`);
      }
    }
    for (const entry of controls.profileEntries) {
      const row = readDeletionControl(db, 'global', entry.key);
      if (!row || row.content_digest !== entry.contentDigest) {
        throw new Error(`Profile deletion control ingestion verification failed: ${entry.key}`);
      }
    }
  });
  triggerSyncTestFault('after-control-ingestion');
  return {
    status: inserted > 0 ? 'ingested' : 'already-ingested',
    controlDigest: controls.controlDigest,
    inserted,
    unchanged,
  };
}
