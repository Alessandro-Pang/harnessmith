import { sha256Prefixed as sha256Text } from '@kyrbis/shared/text/sha256';
import type { Runtime } from '../../../types.js';
import { canonicalJsonString } from '../../memory/storage/canonical-json.js';
import { openStorageDb } from '../../memory/storage/storage-db.js';
import { detectStorageLayout } from '../../memory/storage/storage-layout.js';
import {
  type BackupResourceContent,
  type InspectedBackup,
  parseDeletionControls,
  parsePortableMemoryRecord,
  parsePortableProfileRecord,
  recordBodyResourcePath,
} from '../bundle/backup-contract.js';
import {
  profileIdentityKey,
  recordIdentityKey,
  type SyncControlsProposal,
} from '../sync/sync-contract.js';
import { controlsAlreadyIngested, deletionControlVersionConflicts } from '../sync/sync-controls.js';
import {
  type RestoreLocalState,
  readRestoreLocalState,
  restoreBundleIdentities,
} from './restore-local-state.js';
import type {
  BackupRestoreProposal,
  DetailedRestorePlan,
  RestoreRecordProposal,
} from './restore-plan.js';
import { identityConflicts, revivalDisclosureFor } from './restore-plan-shared.js';

const recordRoles = new Set(['durable', 'closed-history', 'sensitive-history']);

function classifyRestoreRecord(
  key: string,
  remoteDigest: string,
  local: RestoreLocalState,
  isProfile: boolean,
  bundleControlKeys: ReadonlySet<string>,
): {
  action: RestoreRecordProposal['action'];
  conflictReason?: string;
  localDigest: string | null;
} {
  const localDigest = (isProfile ? local.profiles.get(key) : local.documents.get(key)) ?? null;
  if (local.controls.has(key) || bundleControlKeys.has(key)) {
    return { action: 'conflict', conflictReason: 'deletion-conflict', localDigest };
  }
  if (localDigest === remoteDigest) return { action: 'already-present', localDigest };
  if (localDigest !== null) {
    return { action: 'conflict', conflictReason: 'both-changed', localDigest };
  }
  return { action: 'create', localDigest };
}

function restoreControls(
  inspected: InspectedBackup,
  staged: BackupResourceContent[],
): {
  controls: SyncControlsProposal | null;
  bundleControlKeys: Set<string>;
} {
  const controlResource = inspected.resources.find(
    (resource) => resource.role === 'deletion-controls',
  );
  const bundleControlKeys = new Set<string>();
  if (!controlResource) {
    return { controls: null, bundleControlKeys };
  }
  const file = parseDeletionControls(controlResource);
  for (const control of file.controls) {
    bundleControlKeys.add(recordIdentityKey(control.namespace, control.memoryId));
  }
  for (const control of file.profileControls ?? []) {
    bundleControlKeys.add(profileIdentityKey(control.key));
  }
  staged.push(controlResource);
  return {
    controls: {
      resourcePath: 'control/deletions.json',
      resourceSha256: controlResource.sha256,
      controlDigest: file.controlDigest,
      entries: file.controls,
      profileEntries: file.profileControls ?? [],
      action: 'ingest',
    },
    bundleControlKeys,
  };
}

function planRestoreResources(
  inspected: InspectedBackup,
  local: RestoreLocalState,
  bundleControlKeys: ReadonlySet<string>,
  staged: BackupResourceContent[],
): RestoreRecordProposal[] {
  const byPath = new Map(inspected.resources.map((resource) => [resource.path, resource]));
  const records: RestoreRecordProposal[] = [];
  for (const resource of inspected.resources) {
    if (resource.role === 'profile') {
      const profile = parsePortableProfileRecord(resource);
      const key = profileIdentityKey(profile.key);
      const classification = classifyRestoreRecord(
        key,
        profile.contentDigest,
        local,
        true,
        bundleControlKeys,
      );
      records.push({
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
        localDigest: classification.localDigest,
        action: classification.action,
        ...(classification.conflictReason ? { conflictReason: classification.conflictReason } : {}),
      });
      staged.push(resource);
      continue;
    }
    if (!recordRoles.has(resource.role) || !resource.path.startsWith('records/')) continue;
    const record = parsePortableMemoryRecord(resource);
    const bodyPath = recordBodyResourcePath(record.namespace, record.memoryId);
    const bodyResource = byPath.get(bodyPath);
    if (!bodyResource) {
      throw new Error(`Backup record pair is missing its body: ${resource.path}`);
    }
    const key = recordIdentityKey(record.namespace, record.memoryId);
    const classification = classifyRestoreRecord(
      key,
      record.contentDigest,
      local,
      false,
      bundleControlKeys,
    );
    records.push({
      key,
      kind: 'record',
      memoryId: record.memoryId,
      profileKey: null,
      namespace: record.namespace,
      typedIdentity: { type: record.type, kind: record.kind },
      resourcePath: resource.path,
      bodyPath,
      resourceSha256: resource.sha256,
      bodySha256: bodyResource.sha256,
      remoteDigest: record.contentDigest,
      parentDigest: record.parentContentDigest ?? null,
      localDigest: classification.localDigest,
      action: classification.action,
      ...(classification.conflictReason ? { conflictReason: classification.conflictReason } : {}),
    });
    staged.push(resource, bodyResource);
  }
  return records;
}

/** Plan a schema 2 record restore against the target's managed (or absent) root. */
export function planRecordRestore(
  runtime: Runtime,
  inspected: InspectedBackup,
  root: string | null,
  memoryRoot: string,
  expiresOn: string,
): DetailedRestorePlan {
  const scope = inspected.manifest.scope;
  const projectId = inspected.manifest.project?.projectId ?? null;
  const conflicts: Array<{ path: string; reasonCode: string }> = [];
  if (scope === 'project' && root) {
    conflicts.push(...identityConflicts(runtime, inspected, root));
  }
  const layout = detectStorageLayout(memoryRoot);
  if (layout === 'legacy' || layout === 'occupied') {
    conflicts.push({ path: memoryRoot, reasonCode: 'storage-inconsistent' });
  }
  const staged: BackupResourceContent[] = [];
  const { controls, bundleControlKeys } = restoreControls(inspected, staged);
  let records: RestoreRecordProposal[];
  if (layout === 'managed') {
    const db = openStorageDb(memoryRoot, { readOnly: true });
    try {
      const local = readRestoreLocalState(db, scope, projectId, restoreBundleIdentities(inspected));
      records = planRestoreResources(inspected, local, bundleControlKeys, staged);
      if (controls && controlsAlreadyIngested(db, controls)) controls.action = 'already-ingested';
      if (controls && deletionControlVersionConflicts(db, controls).length > 0) {
        conflicts.push({ path: 'control/deletions.json', reasonCode: 'deletion-conflict' });
      }
    } finally {
      db.close();
    }
  } else {
    const empty: RestoreLocalState = {
      documents: new Map(),
      profiles: new Map(),
      controls: new Set(),
    };
    records = planRestoreResources(inspected, empty, bundleControlKeys, staged);
  }
  conflicts.push(
    ...records
      .filter((record) => record.action === 'conflict' && record.conflictReason)
      .map((record) => ({
        path: record.resourcePath,
        reasonCode: record.conflictReason as string,
      })),
  );
  const proposal: BackupRestoreProposal = {
    schemaVersion: 2,
    action: 'restore',
    kind: 'records',
    proposalId: '',
    bundleId: inspected.manifest.bundleId,
    bundleDigest: inspected.manifest.bundleDigest,
    sourceDigest: inspected.manifest.sourceDigest,
    scope,
    sourceProjectId: projectId,
    targetProjectRoot: root,
    targetMemoryRoot: memoryRoot,
    expiresOn,
    records,
    controls,
    resources: [],
    conflicts,
    revivalDisclosure: revivalDisclosureFor(records, controls),
  };
  proposal.proposalId = sha256Text(canonicalJsonString({ ...proposal, proposalId: '' }));
  return { proposal, inspected, entries: [], durable: [], transfers: [], handoffs: [], staged };
}
