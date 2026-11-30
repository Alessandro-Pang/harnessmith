import { readProfileEntries } from '../../../memory/profile/profile-store.js';
import type { SqliteConnection } from '../../../memory/storage/driver/contracts.js';
import type { MemoryNamespace } from '../../../memory/storage/memory-identity.js';
import { boundedAll } from '../../../memory/storage/storage-db.js';
import { StorageFailureError } from '../../../memory/storage/storage-errors.js';
import { maximumBackupRecords } from '../../bundle/backup-selection.js';
import { profileIdentityKey, recordIdentityKey, type SyncBase } from '../sync-contract.js';

export interface LocalState {
  documents: Map<string, { namespace: string; contentDigest: string }>;
  profiles: Map<string, string>;
  base: SyncBase | undefined;
}

export function readLocalState(
  db: SqliteConnection,
  scope: 'project' | 'global',
  projectId: string | null,
  base: SyncBase | undefined,
): LocalState {
  const namespaces = scope === 'global' ? ['global:shared', 'global'] : [`project:${projectId}`];
  const rows = boundedAll<{ memory_id: string; namespace: string; content_digest: string }>(
    db,
    `SELECT memory_id, namespace, content_digest FROM memory_documents
     WHERE namespace IN (${namespaces.map(() => '?').join(', ')})
     ORDER BY namespace, memory_id LIMIT ?`,
    [...namespaces, maximumBackupRecords + 1],
    maximumBackupRecords + 1,
  );
  if (rows.length > maximumBackupRecords) {
    throw new StorageFailureError('storage-inconsistent', 'Sync local record budget exceeded');
  }
  const documents = new Map<string, { namespace: string; contentDigest: string }>();
  for (const row of rows) {
    documents.set(recordIdentityKey(row.namespace as MemoryNamespace, row.memory_id), {
      namespace: row.namespace,
      contentDigest: row.content_digest,
    });
  }
  const profiles = new Map<string, string>();
  if (scope === 'global') {
    for (const entry of readProfileEntries(db)) {
      profiles.set(profileIdentityKey(entry.key), entry.content_digest);
    }
  }
  return { documents, profiles, base };
}
