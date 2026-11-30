import { readProfileEntries } from '../../../memory/profile/profile-store.js';
import type { SqliteConnection } from '../../../memory/storage/driver/contracts.js';
import type { MemoryNamespace } from '../../../memory/storage/memory-identity.js';
import { boundedAll } from '../../../memory/storage/storage-db.js';
import { StorageFailureError } from '../../../memory/storage/storage-errors.js';
import {
  type BackupResourceContent,
  type InspectedBackup,
  parseDeletionControls,
  parsePortableMemoryRecord,
  parsePortableProfileRecord,
  recordBodyResourcePath,
} from '../../bundle/backup-contract.js';
import { maximumBackupRecords } from '../../bundle/backup-selection.js';
import {
  profileIdentityKey,
  recordIdentityKey,
  type SyncBase,
  type SyncConflict,
  type SyncControlsProposal,
  type SyncResourceProposal,
  trustedBaseDigests,
} from '../sync-contract.js';
import { controlsAlreadyIngested, readDeletionControl } from '../sync-controls.js';
import { classifySyncRecord, identityPathConflicts } from './sync-matrix.js';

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

function planRecordResource(
  metadataResource: BackupResourceContent,
  bodyResource: BackupResourceContent | undefined,
  local: LocalState,
  db: SqliteConnection | undefined,
  bundleControlKeys: ReadonlySet<string>,
): SyncResourceProposal {
  const record = parsePortableMemoryRecord(metadataResource);
  const key = recordIdentityKey(record.namespace, record.memoryId);
  const localEntry = local.documents.get(key);
  const control = db ? readDeletionControl(db, record.namespace, record.memoryId) : undefined;
  const classification = classifySyncRecord({
    remoteDigest: record.contentDigest,
    parentDigest: record.parentContentDigest ?? null,
    localDigest: localEntry?.contentDigest ?? null,
    baseDigests: trustedBaseDigests(local.base, key),
    deletionControlPresent: control !== undefined || bundleControlKeys.has(key),
  });
  return {
    key,
    kind: 'record',
    memoryId: record.memoryId,
    profileKey: null,
    namespace: record.namespace,
    typedIdentity: { type: record.type, kind: record.kind },
    resourcePath: metadataResource.path,
    bodyPath: bodyResource?.path ?? recordBodyResourcePath(record.namespace, record.memoryId),
    resourceSha256: metadataResource.sha256,
    bodySha256: bodyResource?.sha256 ?? null,
    remoteDigest: record.contentDigest,
    parentDigest: record.parentContentDigest ?? null,
    baseDigests: trustedBaseDigests(local.base, key),
    localDigest: localEntry?.contentDigest ?? null,
    action: classification.action,
    ...(classification.action === 'conflict' ? { conflictReason: classification.reasonCode } : {}),
  };
}

function planProfileResource(
  resource: BackupResourceContent,
  local: LocalState,
): SyncResourceProposal {
  const profile = parsePortableProfileRecord(resource);
  const key = profileIdentityKey(profile.key);
  const localDigest = local.profiles.get(key) ?? null;
  const classification = classifySyncRecord({
    remoteDigest: profile.contentDigest,
    parentDigest: profile.parentContentDigest ?? null,
    localDigest,
    baseDigests: trustedBaseDigests(local.base, key),
    deletionControlPresent: false,
  });
  return {
    key,
    kind: 'profile',
    memoryId: null,
    profileKey: profile.key,
    namespace: null,
    typedIdentity: null,
    resourcePath: resource.path,
    bodyPath: null,
    resourceSha256: resource.sha256,
    bodySha256: null,
    remoteDigest: profile.contentDigest,
    parentDigest: profile.parentContentDigest ?? null,
    baseDigests: trustedBaseDigests(local.base, key),
    localDigest,
    action: classification.action,
    ...(classification.action === 'conflict' ? { conflictReason: classification.reasonCode } : {}),
  };
}

function planControls(
  inspected: InspectedBackup,
  db: SqliteConnection | undefined,
  staged: BackupResourceContent[],
): { controls: SyncControlsProposal | null; bundleControlKeys: Set<string> } {
  const controlResource = inspected.resources.find(
    (resource) => resource.role === 'deletion-controls',
  );
  const bundleControlKeys = new Set<string>();
  if (!controlResource) return { controls: null, bundleControlKeys };
  const file = parseDeletionControls(controlResource);
  for (const control of file.controls) {
    bundleControlKeys.add(recordIdentityKey(control.namespace, control.memoryId));
  }
  const proposal: SyncControlsProposal = {
    resourcePath: 'control/deletions.json',
    resourceSha256: controlResource.sha256,
    controlDigest: file.controlDigest,
    entries: file.controls,
    action: 'ingest',
  };
  if (db && controlsAlreadyIngested(db, proposal)) proposal.action = 'already-ingested';
  staged.push(controlResource);
  return { controls: proposal, bundleControlKeys };
}

export interface BundlePlan {
  records: SyncResourceProposal[];
  controls: SyncControlsProposal | null;
  staged: BackupResourceContent[];
  conflicts: SyncConflict[];
  excludedResources: number;
}

/** Classify every bundle record/profile against local state and trusted bases. */
export function planBundleRecords(
  inspected: InspectedBackup,
  local: LocalState,
  db: SqliteConnection | undefined,
): BundlePlan {
  const byPath = new Map(inspected.resources.map((resource) => [resource.path, resource]));
  const records: SyncResourceProposal[] = [];
  const staged: BackupResourceContent[] = [];
  const conflicts: SyncConflict[] = [];
  let excludedResources = 0;
  const { controls, bundleControlKeys } = planControls(inspected, db, staged);
  const recordRoles = new Set(['durable', 'closed-history', 'sensitive-history']);
  for (const resource of inspected.resources) {
    if (resource.role === 'profile') {
      records.push(planProfileResource(resource, local));
      staged.push(resource);
      continue;
    }
    if (resource.role === 'deletion-controls' || resource.role === 'transfer-brief') {
      if (resource.role === 'transfer-brief') excludedResources += 1;
      continue;
    }
    if (!recordRoles.has(resource.role) || !resource.path.startsWith('records/')) {
      excludedResources += 1;
      continue;
    }
    const record = parsePortableMemoryRecord(resource);
    const bodyResource = byPath.get(recordBodyResourcePath(record.namespace, record.memoryId));
    if (!bodyResource) {
      throw new Error(`Backup record pair is missing its body: ${resource.path}`);
    }
    records.push(planRecordResource(resource, bodyResource, local, db, bundleControlKeys));
    staged.push(resource, bodyResource);
  }
  // Remote deletion never propagates silently: a trusted base identity that
  // the bundle no longer carries while local still exists is a conflict.
  const bundleKeys = new Set(records.map((record) => record.key));
  const baseEntries = { ...local.base?.published?.entries, ...local.base?.applied?.entries };
  for (const key of Object.keys(baseEntries).sort()) {
    if (bundleKeys.has(key)) continue;
    const entry = baseEntries[key];
    if (!entry) continue;
    const localDigest =
      entry.kind === 'record' ? local.documents.get(key)?.contentDigest : local.profiles.get(key);
    if (localDigest === undefined) continue;
    conflicts.push({ path: entry.resourcePath, reasonCode: 'remote-deleted' });
  }
  conflicts.push(
    ...identityPathConflicts(
      records.map((record) => ({ key: record.key, resourcePath: record.resourcePath })),
    ),
    ...records
      .filter((record) => record.action === 'conflict' && record.conflictReason)
      .map((record) => ({
        path: record.resourcePath,
        reasonCode: record.conflictReason as NonNullable<SyncResourceProposal['conflictReason']>,
      })),
  );
  return { records, controls, staged, conflicts, excludedResources };
}
