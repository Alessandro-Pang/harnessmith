import type { SqliteConnection } from '../../../memory/storage/driver/contracts.js';
import {
  type BackupResourceContent,
  type InspectedBackup,
  parseDeletionControls,
  parsePortableMemoryRecord,
  parsePortableProfileRecord,
  recordBodyResourcePath,
} from '../../bundle/backup-contract.js';
import {
  profileIdentityKey,
  recordIdentityKey,
  type SyncConflict,
  type SyncControlsProposal,
  type SyncResourceProposal,
  trustedBaseDigests,
} from '../sync-contract.js';
import {
  controlsAlreadyIngested,
  deletionControlVersionConflicts,
  readDeletionControl,
} from '../sync-controls.js';
import { classifySyncRecord, identityPathConflicts } from './sync-matrix.js';
import type { LocalState } from './sync-plan-local.js';

export { type LocalState, readLocalState } from './sync-plan-local.js';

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
  db: SqliteConnection | undefined,
  bundleProfileControlKeys: ReadonlySet<string>,
): SyncResourceProposal {
  const profile = parsePortableProfileRecord(resource);
  const key = profileIdentityKey(profile.key);
  const localDigest = local.profiles.get(key) ?? null;
  const control = db ? readDeletionControl(db, 'global', profile.key) : undefined;
  const classification = classifySyncRecord({
    remoteDigest: profile.contentDigest,
    parentDigest: profile.parentContentDigest ?? null,
    localDigest,
    baseDigests: trustedBaseDigests(local.base, key),
    deletionControlPresent: control !== undefined || bundleProfileControlKeys.has(key),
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
): {
  controls: SyncControlsProposal | null;
  bundleControlKeys: Set<string>;
  bundleProfileControlKeys: Set<string>;
  versionConflict: boolean;
} {
  const controlResource = inspected.resources.find(
    (resource) => resource.role === 'deletion-controls',
  );
  const bundleControlKeys = new Set<string>();
  const bundleProfileControlKeys = new Set<string>();
  if (!controlResource) {
    return { controls: null, bundleControlKeys, bundleProfileControlKeys, versionConflict: false };
  }
  const file = parseDeletionControls(controlResource);
  for (const control of file.controls) {
    bundleControlKeys.add(recordIdentityKey(control.namespace, control.memoryId));
  }
  for (const control of file.profileControls ?? []) {
    bundleProfileControlKeys.add(profileIdentityKey(control.key));
  }
  const proposal: SyncControlsProposal = {
    resourcePath: 'control/deletions.json',
    resourceSha256: controlResource.sha256,
    controlDigest: file.controlDigest,
    entries: file.controls,
    profileEntries: file.profileControls ?? [],
    action: 'ingest',
  };
  if (db && controlsAlreadyIngested(db, proposal)) proposal.action = 'already-ingested';
  const versionConflict = db ? deletionControlVersionConflicts(db, proposal).length > 0 : false;
  staged.push(controlResource);
  return { controls: proposal, bundleControlKeys, bundleProfileControlKeys, versionConflict };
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
  const { controls, bundleControlKeys, bundleProfileControlKeys, versionConflict } = planControls(
    inspected,
    db,
    staged,
  );
  if (versionConflict) {
    conflicts.push({ path: 'control/deletions.json', reasonCode: 'deletion-conflict' });
  }
  const recordRoles = new Set(['durable', 'closed-history', 'sensitive-history']);
  for (const resource of inspected.resources) {
    if (resource.role === 'profile') {
      records.push(planProfileResource(resource, local, db, bundleProfileControlKeys));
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
  // Only bundle-selected categories are judged: profiles travel exclusively
  // in an explicit global opt-in bundle, so a default bundle that never
  // selects profiles cannot report them as remote-deleted.
  const profileSelected =
    inspected.manifest.scope === 'global' && inspected.manifest.global?.includeProfile === true;
  const bundleKeys = new Set(records.map((record) => record.key));
  const baseEntries = { ...local.base?.published?.entries, ...local.base?.applied?.entries };
  for (const key of Object.keys(baseEntries).sort()) {
    if (bundleKeys.has(key)) continue;
    const entry = baseEntries[key];
    if (!entry) continue;
    if (entry.kind === 'profile' && !profileSelected) continue;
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
