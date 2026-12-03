import { readProfileEntry } from '../../memory/profile/profile-store.js';
import type { SqliteConnection } from '../../memory/storage/driver/contracts.js';
import type { MemoryNamespace } from '../../memory/storage/memory-identity.js';
import { readDocumentRow } from '../../memory/storage/storage-rows.js';
import {
  type InspectedBackup,
  parsePortableMemoryRecord,
  parsePortableProfileRecord,
} from '../bundle/backup-contract.js';
import { profileIdentityKey, recordIdentityKey } from '../sync/sync-contract.js';
import { isProfileControlIdentity, readDeletionControl } from '../sync/sync-controls.js';

const recordRoles = new Set(['durable', 'closed-history', 'sensitive-history']);

/** Bundle record/profile identities used for the keyed local-state read. */
export function restoreBundleIdentities(inspected: InspectedBackup): RestoreLocalIdentities {
  const records: Array<{ namespace: MemoryNamespace; memoryId: string }> = [];
  const profileKeys: string[] = [];
  for (const resource of inspected.resources) {
    if (resource.role === 'profile') {
      profileKeys.push(parsePortableProfileRecord(resource).key);
      continue;
    }
    if (!recordRoles.has(resource.role) || !resource.path.startsWith('records/')) continue;
    const record = parsePortableMemoryRecord(resource);
    records.push({ namespace: record.namespace, memoryId: record.memoryId });
  }
  return { records, profileKeys };
}

export interface RestoreLocalState {
  documents: Map<string, string>;
  profiles: Map<string, string>;
  controls: Set<string>;
}

/** The bundle identities whose local state must be read for restore classification. */
export interface RestoreLocalIdentities {
  records: ReadonlyArray<{ namespace: MemoryNamespace; memoryId: string }>;
  profileKeys: readonly string[];
}

/**
 * Keyed read of the target's local records, profiles and deletion controls for
 * exactly the bundle identities. A SQL `LIMIT` window over the whole table cannot
 * detect truncation (the cap hides the overflow), so a tombstone sorted after the
 * window would silently vanish and the identity could be resurrected. Per-identity
 * keyed reads are bounded by the bundle size, never scan the full table, and see
 * every tombstone regardless of table size. Scope namespaces are still enforced.
 */
export function readRestoreLocalState(
  db: SqliteConnection,
  scope: 'project' | 'global',
  projectId: string | null,
  identities: RestoreLocalIdentities,
): RestoreLocalState {
  const namespaces = new Set<string>(
    scope === 'global' ? ['global:shared', 'global'] : [`project:${projectId}`],
  );
  const documents = new Map<string, string>();
  const controls = new Set<string>();
  for (const { namespace, memoryId } of identities.records) {
    if (!namespaces.has(namespace)) continue;
    const row = readDocumentRow(db, memoryId);
    if (row && row.namespace === namespace) {
      documents.set(recordIdentityKey(namespace, memoryId), row.content_digest);
    }
    const control = readDeletionControl(db, namespace, memoryId);
    if (control) {
      controls.add(
        isProfileControlIdentity(control.typed_identity)
          ? profileIdentityKey(control.memory_id)
          : recordIdentityKey(control.namespace as MemoryNamespace, control.memory_id),
      );
    }
  }
  const profiles = new Map<string, string>();
  if (scope === 'global') {
    for (const key of identities.profileKeys) {
      const entry = readProfileEntry(db, key);
      if (entry) profiles.set(profileIdentityKey(key), entry.content_digest);
      const control = readDeletionControl(db, 'global', key);
      if (control && isProfileControlIdentity(control.typed_identity)) {
        controls.add(profileIdentityKey(key));
      }
    }
  }
  return { documents, profiles, controls };
}
