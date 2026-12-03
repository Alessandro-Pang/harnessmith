import { sha256Prefixed as sha256Text } from '@kyrbis/shared/text/sha256';
import type { Runtime } from '../../../types.js';
import { calendarDate } from '../../filesystem/calendar-date.js';
import { centralProjectMemoryRoot } from '../../memory/project/central-store.js';
import { readProjectBinding } from '../../memory/project/project-binding.js';
import { canonicalJsonString } from '../../memory/storage/canonical-json.js';
import { type MemoryNamespace, projectNamespace } from '../../memory/storage/memory-identity.js';
import { openStorageDb } from '../../memory/storage/storage-db.js';
import { StorageFailureError } from '../../memory/storage/storage-errors.js';
import { detectStorageLayout } from '../../memory/storage/storage-layout.js';
import { resolveProjectRoot } from '../../workspace/project-snapshot.js';
import { readSyncBase } from '../sync/sync-base.js';
import {
  emptyArtifacts,
  enumerateLocalCopies,
  enumerateTargets,
  unerasableCopies,
} from './forget-plan-artifacts.js';

/**
 * Forget plan (design §4.6, WP7 T07-02). Strictly read-only: it enumerates the
 * target SQLite rows, profile keys, bodies, references, derived Core/index/
 * cache/staging/recovery artifacts, local bundle copies, restore journals and
 * sync base entries, and discloses every copy that cannot be erased (Git
 * history, remote branches, old checkouts, external bundles).
 */
export interface ForgetTarget {
  kind: 'record' | 'profile';
  key: string;
  memoryId: string | null;
  profileKey: string | null;
  namespace: MemoryNamespace | null;
  contentDigest: string | null;
  bodyPath: string | null;
  found: boolean;
}

export interface ForgetPlan {
  schemaVersion: 2;
  action: 'forget-plan';
  proposalId: string;
  scope: 'project' | 'global';
  projectId: string | null;
  targetProjectRoot: string | null;
  targetMemoryRoot: string;
  targets: ForgetTarget[];
  artifacts: {
    dbRows: string[];
    bodies: string[];
    references: string[];
    derived: string[];
    staging: string[];
    recovery: string[];
    bundles: string[];
    restoreJournals: string[];
    syncBaseEntries: string[];
  };
  unerasable: string[];
  conflicts: Array<{ path: string; reasonCode: string }>;
  expiresOn: string;
}

export interface ForgetTargetRequest {
  memoryIds?: string[];
  profileKeys?: string[];
}

interface ForgetScope {
  scope: 'project' | 'global';
  root: string | null;
  projectId: string | null;
  memoryRoot: string;
  namespace: MemoryNamespace | null;
}

function resolveForgetScope(runtime: Runtime, projectRoot: string | undefined): ForgetScope {
  if (!projectRoot) {
    return {
      scope: 'global',
      root: null,
      projectId: null,
      memoryRoot: runtime.memoryHome,
      namespace: null,
    };
  }
  const root = resolveProjectRoot(projectRoot);
  const binding = readProjectBinding(runtime.stateRoot, root);
  if (!binding) {
    throw new StorageFailureError('storage-inconsistent', 'Forget requires a bound project');
  }
  return {
    scope: 'project',
    root,
    projectId: binding.projectId,
    memoryRoot: centralProjectMemoryRoot(runtime, binding.projectId),
    namespace: projectNamespace(binding.projectId),
  };
}

export function planForget(
  runtime: Runtime,
  projectRoot: string | undefined,
  request: ForgetTargetRequest,
): ForgetPlan {
  const { scope, root, projectId, memoryRoot, namespace } = resolveForgetScope(
    runtime,
    projectRoot,
  );
  const layout = detectStorageLayout(memoryRoot);
  if (layout !== 'managed') {
    throw new StorageFailureError(
      layout === 'legacy' ? 'storage-inconsistent' : 'layout-occupied',
      `Forget target is not a managed schema 2 layout: ${memoryRoot}`,
    );
  }
  const conflicts: Array<{ path: string; reasonCode: string }> = [];
  const targets: ForgetTarget[] = [];
  const artifacts = emptyArtifacts();
  const db = openStorageDb(memoryRoot, { readOnly: true });
  try {
    enumerateTargets(db, memoryRoot, request, scope, namespace, targets, artifacts, conflicts);
  } finally {
    db.close();
  }
  const base = readSyncBase(runtime.stateRoot, scope, projectId ?? undefined);
  for (const target of targets) {
    if (base?.published?.entries[target.key]) {
      artifacts.syncBaseEntries.push(`published:${target.key}`);
    }
    if (base?.applied?.entries[target.key]) {
      artifacts.syncBaseEntries.push(`applied:${target.key}`);
    }
  }
  enumerateLocalCopies(runtime, new Set(targets.map((target) => target.key)), artifacts, conflicts);
  const plan: ForgetPlan = {
    schemaVersion: 2,
    action: 'forget-plan',
    proposalId: '',
    scope,
    projectId,
    targetProjectRoot: root,
    targetMemoryRoot: memoryRoot,
    targets,
    artifacts,
    unerasable: unerasableCopies,
    conflicts,
    expiresOn: calendarDate(runtime),
  };
  plan.proposalId = sha256Text(canonicalJsonString({ ...plan, proposalId: '' }));
  return plan;
}
