import type { Runtime } from '../../../../types.js';
import {
  findIdentityByAliases,
  readIdentityIfPresent,
  readProjectBinding,
} from '../../../memory/project/project-registry-files.js';
import { normalizeRemoteAlias } from '../../../memory/project/remote-alias.js';
import type { InspectedBackup } from '../../bundle/backup-contract.js';
import type { SyncConflict, SyncConflictReason, SyncRecordAction } from '../sync-contract.js';

/**
 * Three-way conflict matrix (design §3.6.3, WP7 T07-07). Comparison unit is the
 * full canonical record identified by stable memoryId / profile key and
 * contentDigest. No updatedAt last-write-wins, no semanticDigest version
 * comparison, no field-level merge. Deletion/identity prechecks run first;
 * explicit initial-adoption is evaluated before base-unavailable so a fresh
 * device can receive a non-genesis current version.
 */
export interface RecordComparisonInput {
  remoteDigest: string;
  parentDigest: string | null;
  localDigest: string | null;
  baseDigests: readonly string[];
  deletionControlPresent: boolean;
}

export type RecordClassification =
  | { action: Exclude<SyncRecordAction, 'conflict'> }
  | { action: 'conflict'; reasonCode: SyncConflictReason };

export function classifySyncRecord(input: RecordComparisonInput): RecordClassification {
  const { remoteDigest, parentDigest, localDigest, baseDigests, deletionControlPresent } = input;
  // 1. Deletion precheck: a tombstone blocks create and conflicts with a body.
  if (deletionControlPresent) {
    return { action: 'conflict', reasonCode: 'deletion-conflict' };
  }
  // 2. Identical content always wins as already-present.
  if (localDigest !== null && localDigest === remoteDigest) {
    return { action: 'already-present' };
  }
  const hasBase = baseDigests.length > 0;
  if (localDigest === null) {
    // Local absence with a trusted base is a local deletion/state gap; it can
    // never be overwritten through initial-adoption.
    if (hasBase) return { action: 'conflict', reasonCode: 'local-deleted' };
    // 4. Explicit initial-adoption precedes the non-empty-parent
    // base-unavailable decision: a new device may accept the inspected current
    // version without claiming its ancestry was verified.
    return { action: 'initial-adoption' };
  }
  // 3. Remote equals any trusted base while local moved on: local-ahead.
  // This also covers genesis remote replay (parent may be empty).
  if (baseDigests.includes(remoteDigest)) {
    return { action: 'local-ahead' };
  }
  if (!hasBase) {
    // 6. Genesis remote without any trusted base but an existing local record.
    if (parentDigest === null) {
      return { action: 'conflict', reasonCode: 'local-untracked' };
    }
    // The current local version itself can serve as the trusted parent.
    if (parentDigest === localDigest) {
      return { action: 'update-fast-forward' };
    }
    return { action: 'conflict', reasonCode: 'base-unavailable' };
  }
  // 5. Non-empty parent must match a trusted base entry or the current local
  // digest exactly; an unknown ancestor is never treated as an empty base.
  if (parentDigest !== null) {
    const parentTrusted = baseDigests.includes(parentDigest) || parentDigest === localDigest;
    if (!parentTrusted) {
      return { action: 'conflict', reasonCode: 'base-unavailable' };
    }
    if (baseDigests.includes(localDigest) || localDigest === parentDigest) {
      return { action: 'update-fast-forward' };
    }
    return { action: 'conflict', reasonCode: 'both-changed' };
  }
  // Genesis remote against a tracked identity with divergent content.
  return { action: 'conflict', reasonCode: 'both-changed' };
}

export function syncIdentityConflicts(
  runtime: Runtime,
  inspected: InspectedBackup,
  root: string,
): SyncConflict[] {
  const project = inspected.manifest.project;
  if (!project) return [];
  const sourceProjectId = project.projectId;
  const binding = readProjectBinding(runtime.stateRoot, root);
  const boundIdentity = binding
    ? readIdentityIfPresent(runtime.stateRoot, binding.projectId)
    : undefined;
  if (binding && (binding.projectId !== sourceProjectId || !boundIdentity)) {
    return [{ path: root, reasonCode: 'project-identity-conflict' }];
  }
  // Every source alias (and every alias the bound identity already owns) must
  // stay owned by the source project, even when the binding already matches.
  const aliases = new Set<string>(boundIdentity?.remoteAliases ?? []);
  for (const alias of project.remoteAliases) {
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

/**
 * Bundle-level identity/path precheck: one stable identity may appear at only
 * one canonical resource path, and case-variant paths collide fail-closed.
 */
export function identityPathConflicts(
  entries: ReadonlyArray<{ key: string; resourcePath: string }>,
): SyncConflict[] {
  const conflicts: SyncConflict[] = [];
  const pathsByKey = new Map<string, Set<string>>();
  const lowerPaths = new Map<string, string>();
  for (const { key, resourcePath } of entries) {
    const paths = pathsByKey.get(key) ?? new Set<string>();
    paths.add(resourcePath);
    pathsByKey.set(key, paths);
    const lower = resourcePath.toLowerCase();
    const owner = lowerPaths.get(lower);
    if (owner !== undefined && owner !== resourcePath) {
      conflicts.push({ path: resourcePath, reasonCode: 'path-collision' });
    }
    lowerPaths.set(lower, resourcePath);
  }
  for (const paths of pathsByKey.values()) {
    if (paths.size > 1) {
      for (const path of paths) conflicts.push({ path, reasonCode: 'identity-duplicate' });
    }
  }
  return conflicts;
}
