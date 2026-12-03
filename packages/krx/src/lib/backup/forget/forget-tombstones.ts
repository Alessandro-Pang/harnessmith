import { readProfileEntry } from '../../memory/profile/profile-store.js';
import type { SqliteConnection } from '../../memory/storage/driver/contracts.js';
import type { MemoryNamespace } from '../../memory/storage/memory-identity.js';
import { readDocumentRow } from '../../memory/storage/storage-rows.js';
import {
  canonicalDeletionControls,
  canonicalProfileDeletionControls,
  type DeletionControlEntry,
  type DeletionControlsFile,
  deletionControlDigest,
  type ProfileDeletionControlEntry,
} from '../bundle/backup-contract.js';
import type { ForgetPlan } from './forget-plan.js';

/**
 * Authorized non-body tombstones for one forget apply: record tombstones carry
 * the typed identity and deleted digest; profile tombstones are keyed by the
 * stable dimension key. Neither stores narrative content.
 */
export function buildTombstones(
  db: SqliteConnection,
  plan: ForgetPlan,
  now: string,
): {
  controls: DeletionControlEntry[];
  profileControls: ProfileDeletionControlEntry[];
  controlDigest: string;
} {
  const controls: DeletionControlEntry[] = [];
  const profileControls: ProfileDeletionControlEntry[] = [];
  for (const target of plan.targets) {
    if (!target.found) continue;
    if (target.kind === 'profile') {
      const entry = readProfileEntry(db, target.profileKey as string);
      if (!entry) continue;
      profileControls.push({
        key: target.profileKey as string,
        ...(entry.parent_content_digest
          ? { parentContentDigest: entry.parent_content_digest }
          : {}),
        contentDigest: target.contentDigest as string,
        deletedAt: now,
      });
      continue;
    }
    const row = readDocumentRow(db, target.memoryId as string);
    if (!row) continue;
    controls.push({
      namespace: target.namespace as MemoryNamespace,
      memoryId: target.memoryId as string,
      typedIdentity: {
        type: row.type as DeletionControlEntry['typedIdentity']['type'],
        kind: row.kind as DeletionControlEntry['typedIdentity']['kind'],
      },
      ...(row.parent_content_digest ? { parentContentDigest: row.parent_content_digest } : {}),
      contentDigest: target.contentDigest as string,
      deletedAt: now,
    });
  }
  const file: DeletionControlsFile = {
    format: 'kyrbis-deletion-controls',
    schemaVersion: 2,
    kind: 'deletion-controls',
    controls: canonicalDeletionControls(controls),
    ...(profileControls.length > 0
      ? { profileControls: canonicalProfileDeletionControls(profileControls) }
      : {}),
    controlDigest: '',
  };
  file.controlDigest = deletionControlDigest(file);
  return { controls, profileControls, controlDigest: file.controlDigest };
}
