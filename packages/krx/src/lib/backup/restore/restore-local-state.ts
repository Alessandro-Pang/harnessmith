import { readProfileEntries } from '../../memory/profile/profile-store.js';
import type { SqliteConnection } from '../../memory/storage/driver/contracts.js';
import type { MemoryNamespace } from '../../memory/storage/memory-identity.js';
import { boundedAll } from '../../memory/storage/storage-db.js';
import { profileIdentityKey, recordIdentityKey } from '../sync/sync-contract.js';

export interface RestoreLocalState {
  documents: Map<string, string>;
  profiles: Map<string, string>;
  controls: Set<string>;
}

/** Bounded read of the target's local records, profiles and deletion controls. */
export function readRestoreLocalState(
  db: SqliteConnection,
  scope: 'project' | 'global',
  projectId: string | null,
): RestoreLocalState {
  const namespaces = scope === 'global' ? ['global:shared', 'global'] : [`project:${projectId}`];
  const rows = boundedAll<{ memory_id: string; namespace: string; content_digest: string }>(
    db,
    `SELECT memory_id, namespace, content_digest FROM memory_documents
     WHERE namespace IN (${namespaces.map(() => '?').join(', ')})
     ORDER BY namespace, memory_id LIMIT 4097`,
    [...namespaces],
    4097,
  );
  const documents = new Map<string, string>();
  for (const row of rows) {
    documents.set(
      recordIdentityKey(row.namespace as MemoryNamespace, row.memory_id),
      row.content_digest,
    );
  }
  const profiles = new Map<string, string>();
  if (scope === 'global') {
    for (const entry of readProfileEntries(db)) {
      profiles.set(profileIdentityKey(entry.key), entry.content_digest);
    }
  }
  const controlRows = boundedAll<{ namespace: string; memory_id: string }>(
    db,
    `SELECT namespace, memory_id FROM deletion_controls
     WHERE namespace IN (${namespaces.map(() => '?').join(', ')})
     ORDER BY namespace, memory_id LIMIT 4097`,
    [...namespaces],
    4097,
  );
  const controls = new Set(
    controlRows.map((row) => recordIdentityKey(row.namespace as MemoryNamespace, row.memory_id)),
  );
  return { documents, profiles, controls };
}
