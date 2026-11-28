import { join } from 'node:path';
import type { Runtime } from '../../../types.js';
import {
  findIdentityByAliases,
  readIdentityIfPresent,
  readProjectBinding,
} from '../../memory/project/project-registry-files.js';
import { normalizeRemoteAlias } from '../../memory/project/remote-alias.js';
import type { BackupResourceContent, InspectedBackup } from '../bundle/backup-contract.js';
import type { LocalMemoryScan } from './sync-allowlist.js';
import type {
  SyncBaseEntry,
  SyncConflict,
  SyncIdentity,
  SyncResourceProposal,
} from './sync-contract.js';

type Classification =
  | { action: 'create' | 'already-present' | 'update-fast-forward' | 'local-ahead' }
  | { action: 'conflict'; reasonCode: 'local-untracked' | 'both-changed' | 'local-deleted' };

/** ADR-0003 conflict matrix; identical content always wins as already-present. */
function classifySyncResource(
  remoteSha: string,
  localSha: string | null,
  baseSha: string | null,
): Classification {
  if (localSha === remoteSha) return { action: 'already-present' };
  if (baseSha === null) {
    return localSha === null
      ? { action: 'create' }
      : { action: 'conflict', reasonCode: 'local-untracked' };
  }
  if (localSha === null) return { action: 'conflict', reasonCode: 'local-deleted' };
  if (localSha === baseSha) return { action: 'update-fast-forward' };
  if (remoteSha === baseSha) return { action: 'local-ahead' };
  return { action: 'conflict', reasonCode: 'both-changed' };
}

export function syncIdentityConflicts(
  runtime: Runtime,
  inspected: InspectedBackup,
  root: string,
): SyncConflict[] {
  const sourceProjectId = inspected.manifest.project.projectId;
  const binding = readProjectBinding(runtime.stateRoot, root);
  const boundIdentity = binding
    ? readIdentityIfPresent(runtime.stateRoot, binding.projectId)
    : undefined;
  if (binding && (binding.projectId !== sourceProjectId || !boundIdentity)) {
    return [{ path: root, reasonCode: 'project-identity-conflict' }];
  }
  // Every source alias (and every alias the bound identity already owns) must
  // stay owned by the source project, even when the binding already matches;
  // otherwise ensureProjectBinding would only fail after content was applied.
  const aliases = new Set<string>(boundIdentity?.remoteAliases ?? []);
  for (const alias of inspected.manifest.project.remoteAliases) {
    const normalized = normalizeRemoteAlias(alias);
    if (normalized) aliases.add(normalized);
  }
  for (const alias of aliases) {
    const owner = findIdentityByAliases(runtime.stateRoot, [alias]);
    if (owner && owner.projectId !== sourceProjectId) {
      return [{ path: root, reasonCode: 'remote-alias-conflict' }];
    }
  }
  return [];
}

export interface PlannedResource {
  resource: SyncResourceProposal;
  conflict?: SyncConflict;
  entry?: { path: string; content: string };
}

export function planDurableResource(
  resource: BackupResourceContent,
  targetPath: string,
  identity: SyncIdentity | null,
  local: LocalMemoryScan,
  baseEntries: Record<string, SyncBaseEntry>,
): PlannedResource {
  const localFile = local.files.get(resource.path);
  const base: SyncResourceProposal = {
    path: resource.path,
    identity,
    sourceDigest: resource.sha256,
    baseDigest: baseEntries[resource.path]?.sha256 ?? null,
    localDigest: localFile?.sha256 ?? null,
    action: 'conflict',
    targetPath,
  };
  if (!identity) {
    return {
      resource: base,
      conflict: { path: targetPath, reasonCode: 'invalid-durable-document' },
    };
  }
  if (localFile && localFile.nlink !== 1) {
    return { resource: base, conflict: { path: targetPath, reasonCode: 'unsafe-target' } };
  }
  const caseVariant = [...local.files.keys()].some(
    (key) => key !== resource.path && key.toLowerCase() === resource.path.toLowerCase(),
  );
  if (caseVariant) {
    return { resource: base, conflict: { path: targetPath, reasonCode: 'path-collision' } };
  }
  const classification = classifySyncResource(resource.sha256, base.localDigest, base.baseDigest);
  if (classification.action === 'conflict') {
    return {
      resource: base,
      conflict: { path: targetPath, reasonCode: classification.reasonCode },
    };
  }
  const entry =
    classification.action === 'create' || classification.action === 'update-fast-forward'
      ? { path: targetPath, content: resource.content }
      : undefined;
  return { resource: { ...base, action: classification.action }, ...(entry ? { entry } : {}) };
}

export function identityDuplicateConflicts(
  candidates: Array<{ resource: BackupResourceContent; identity: SyncIdentity | null }>,
  local: LocalMemoryScan,
  memoryRoot: string,
  pathCollisions: ReadonlySet<string>,
): SyncConflict[] {
  const bundlePaths = new Map<string, string[]>();
  for (const { resource, identity } of candidates) {
    if (!identity) continue;
    const paths = bundlePaths.get(identity.digest) ?? [];
    paths.push(resource.path);
    bundlePaths.set(identity.digest, paths);
  }
  const conflicts: SyncConflict[] = [];
  for (const { resource, identity } of candidates) {
    if (!identity || pathCollisions.has(resource.path)) continue;
    const localPaths = local.identities
      .filter((entry) => entry.identity.digest === identity.digest)
      .map((entry) => entry.relPath);
    const sharedLocally = localPaths.some((path) => path !== resource.path);
    const sharedInBundle = (bundlePaths.get(identity.digest) ?? []).some(
      (path) => path !== resource.path,
    );
    // A local document at the same path owns the identity; any other path
    // carrying it would create a second document and must fail closed.
    const locallyOwned = localPaths.includes(resource.path);
    if (sharedLocally || (sharedInBundle && !locallyOwned)) {
      conflicts.push({
        path: join(memoryRoot, ...resource.path.split('/')),
        reasonCode: 'identity-duplicate',
      });
    }
  }
  return conflicts;
}

export function remoteDeletedResources(
  baseEntries: Record<string, SyncBaseEntry>,
  durable: BackupResourceContent[],
  local: LocalMemoryScan,
  memoryRoot: string,
): PlannedResource[] {
  const remotePaths = new Set(durable.map((resource) => resource.path));
  const planned: PlannedResource[] = [];
  for (const path of Object.keys(baseEntries).sort()) {
    const entry = baseEntries[path];
    const localFile = local.files.get(path);
    if (remotePaths.has(path) || !entry || !localFile) continue;
    const targetPath = join(memoryRoot, ...path.split('/'));
    planned.push({
      resource: {
        path,
        identity: entry.identity,
        sourceDigest: null,
        baseDigest: entry.sha256,
        localDigest: localFile.sha256,
        action: 'conflict',
        targetPath,
      },
      conflict: { path: targetPath, reasonCode: 'remote-deleted' },
    });
  }
  return planned;
}
