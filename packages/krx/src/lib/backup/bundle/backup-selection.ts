import { readProfileEntries } from '../../memory/profile/profile-store.js';
import { canonicalJsonFile } from '../../memory/storage/canonical-json.js';
import { readStorageBody } from '../../memory/storage/check/storage-check.js';
import type { SqliteConnection } from '../../memory/storage/driver/contracts.js';
import { parseBodyDocument } from '../../memory/storage/memory-digest.js';
import { type MemoryNamespace, projectNamespace } from '../../memory/storage/memory-identity.js';
import { boundedAll } from '../../memory/storage/storage-db.js';
import { type DocumentRow, metadataWithSources } from '../../memory/storage/storage-rows.js';
import {
  type BackupContentClass,
  type BackupProfile,
  type BackupScope,
  canonicalDeletionControls,
  canonicalProfileDeletionControls,
  type DeletionControlEntry,
  type DeletionControlsFile,
  deletionControlDigest,
  deletionControlsPath,
  type ProfileDeletionControlEntry,
  profileResourcePath,
  recordBodyResourcePath,
  recordContentClass,
  recordMetadataPath,
} from './backup-contract.js';

export { selectWorkStateResources } from './backup-work-state.js';

export interface SelectedBackupResource {
  path: string;
  role: BackupContentClass;
  content: string;
}

/** Export budget: each record consumes a metadata/body pair. */
export const maximumBackupRecords = 4_096;

function scopeNamespaces(scope: BackupScope, projectId: string | null): MemoryNamespace[] {
  if (scope === 'global') return ['global:shared', 'global'];
  if (!projectId) throw new Error('Project backup selection requires a projectId');
  return [projectNamespace(projectId)];
}

function selectDocumentRows(
  db: SqliteConnection,
  namespaces: readonly MemoryNamespace[],
): DocumentRow[] {
  return boundedAll<DocumentRow>(
    db,
    `SELECT * FROM memory_documents
     WHERE namespace IN (${namespaces.map(() => '?').join(', ')})
     ORDER BY namespace, memory_id LIMIT ?`,
    [...namespaces, maximumBackupRecords + 1],
    maximumBackupRecords + 1,
  );
}

function selectDeletionControls(
  db: SqliteConnection,
  namespaces: readonly MemoryNamespace[],
): { controls: DeletionControlEntry[]; profileControls: ProfileDeletionControlEntry[] } {
  const rows = boundedAll<{
    namespace: string;
    memory_id: string;
    typed_identity: string;
    parent_content_digest: string | null;
    content_digest: string;
    deleted_at: string;
  }>(
    db,
    `SELECT namespace, memory_id, typed_identity, parent_content_digest, content_digest, deleted_at
     FROM deletion_controls
     WHERE namespace IN (${namespaces.map(() => '?').join(', ')})
     ORDER BY namespace, memory_id LIMIT ?`,
    [...namespaces, maximumBackupRecords + 1],
    maximumBackupRecords + 1,
  );
  if (rows.length > maximumBackupRecords) {
    throw new Error('Backup deletion-control budget exceeded');
  }
  const controls: DeletionControlEntry[] = [];
  const profileControls: ProfileDeletionControlEntry[] = [];
  for (const row of rows) {
    const typed = JSON.parse(row.typed_identity) as { type?: string; kind?: string };
    if (typed.kind === 'profile') {
      // Profile tombstones are keyed by the stable dimension key, never body.
      profileControls.push({
        key: row.memory_id,
        ...(row.parent_content_digest === null
          ? {}
          : { parentContentDigest: row.parent_content_digest }),
        contentDigest: row.content_digest,
        deletedAt: row.deleted_at,
      });
      continue;
    }
    controls.push({
      namespace: row.namespace as MemoryNamespace,
      memoryId: row.memory_id,
      typedIdentity: typed as DeletionControlEntry['typedIdentity'],
      ...(row.parent_content_digest === null
        ? {}
        : { parentContentDigest: row.parent_content_digest }),
      contentDigest: row.content_digest,
      deletedAt: row.deleted_at,
    });
  }
  return { controls, profileControls };
}

/**
 * Schema 2 portable selection from the SQLite store (design §3.6.2). Durable
 * distilled records and closed history are default; sensitive history requires
 * the full profile. Profiles only enter an explicit global bundle. Project
 * selection never reads global namespaces.
 */
export function selectStorageBackupResources(
  db: SqliteConnection,
  root: string,
  scope: BackupScope,
  projectId: string | null,
  profile: BackupProfile,
  includeProfile: boolean,
): SelectedBackupResource[] {
  const namespaces = scopeNamespaces(scope, projectId);
  const rows = selectDocumentRows(db, namespaces);
  if (rows.length > maximumBackupRecords) {
    throw new Error(`Backup record budget exceeded: at most ${maximumBackupRecords} records`);
  }
  const resources: SelectedBackupResource[] = [];
  for (const row of rows) {
    const metadata = metadataWithSources(db, row);
    const body = readStorageBody(root, row.body_path);
    const parsed = parseBodyDocument(body, `Backup body ${row.body_path}`);
    if (parsed.memoryId !== row.memory_id) {
      throw new Error(`Backup body identity drift: ${row.body_path}`);
    }
    const role =
      scope === 'global' && row.namespace === 'global'
        ? 'sensitive-history'
        : recordContentClass(metadata);
    if (role === 'sensitive-history' && profile !== 'full') continue;
    const { revision: _revision, ...portable } = metadata;
    resources.push(
      {
        path: recordMetadataPath(metadata.namespace, metadata.memoryId),
        role,
        content: canonicalJsonFile(portable),
      },
      {
        path: recordBodyResourcePath(metadata.namespace, metadata.memoryId),
        role,
        content: body,
      },
    );
  }
  if (scope === 'global' && includeProfile) {
    for (const entry of readProfileEntries(db)) {
      const portable = {
        schemaVersion: 2 as const,
        key: entry.key,
        value: entry.value,
        evidence: entry.evidence,
        confidence: entry.confidence,
        sourceRef: entry.source_ref,
        createdAt: entry.created_at,
        updatedAt: entry.updated_at,
        ...(entry.parent_content_digest === null
          ? {}
          : { parentContentDigest: entry.parent_content_digest }),
        contentDigest: entry.content_digest,
      };
      resources.push({
        path: profileResourcePath(entry.key),
        role: 'profile',
        content: canonicalJsonFile(portable),
      });
    }
  }
  const { controls, profileControls } = selectDeletionControls(db, namespaces);
  if (controls.length > 0 || profileControls.length > 0) {
    const file: DeletionControlsFile = {
      format: 'kyrbis-deletion-controls',
      schemaVersion: 2,
      kind: 'deletion-controls',
      controls: canonicalDeletionControls(controls),
      // Tombstones travel with every bundle of the scope, independent of the
      // profile content opt-in, so an old bundle can never resurrect a key.
      ...(profileControls.length > 0
        ? { profileControls: canonicalProfileDeletionControls(profileControls) }
        : {}),
      controlDigest: '',
    };
    file.controlDigest = deletionControlDigest(file);
    resources.push({
      path: deletionControlsPath,
      role: 'deletion-controls',
      content: canonicalJsonFile(file),
    });
  }
  return resources.sort((left, right) => left.path.localeCompare(right.path));
}
