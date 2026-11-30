import { existsSync, statSync } from 'node:fs';
import { assertRuntimeCanMutate } from '../../../runtime.js';
import type { Runtime } from '../../../types.js';
import { withMemoryLock } from '../../filesystem/locking/memory-lock.js';
import { readProjectRemoteUrls } from '../../workspace/project-remotes.js';
import {
  centralProjectMemoryRoot,
  ensureCentralProjectRecord,
  initializeCentralStore,
} from '../project/central-store.js';
import { ensureProjectBinding } from '../project/project-binding.js';
import {
  assertProjectMemoryContextWritable,
  canonicalProjectRoot,
  type ProjectMemoryContext,
  resolveProjectMemoryContext,
} from '../project/project-memory-context.js';
import type { SqliteConnection } from './driver/contracts.js';
import { type MemoryNamespace, projectNamespace } from './memory-identity.js';
import { openStorageDb } from './storage-db.js';
import { StorageFailureError } from './storage-errors.js';
import {
  detectStorageLayout,
  initializeStorageRoot,
  initializeStorageRootUnlocked,
  storageDirectoryMode,
} from './storage-layout.js';

/**
 * Scope resolution and transaction boundaries for the schema 2 storage.
 * Writes hold the Memory root lock for the whole operation; reads are bounded
 * and lock-free (WAL). Project initialization reuses the ADR-0005 central
 * binding/store/record owners but creates only the new managed layout — never
 * the legacy Markdown skeleton.
 */
export interface StorageScope {
  root: string;
  rootKind: 'global' | 'project';
  namespace: MemoryNamespace;
  projectId: string | null;
  context: ProjectMemoryContext;
}

export function resolveStorageScope(runtime: Runtime, scope: string): StorageScope {
  const context = resolveProjectMemoryContext(runtime, scope);
  if (context.rootKind === 'global-personal') {
    return {
      root: context.memoryRoot,
      rootKind: 'global',
      namespace: 'global',
      projectId: null,
      context,
    };
  }
  if (context.resolution !== 'bound' || !context.projectId) {
    throw new StorageFailureError(
      'storage-inconsistent',
      `Project Memory context is ${context.resolution}; initialize the central store first`,
    );
  }
  return {
    root: context.memoryRoot,
    rootKind: 'project',
    namespace: projectNamespace(context.projectId),
    projectId: context.projectId,
    context,
  };
}

export interface ProjectStorageInitialization {
  root: string;
  projectId: string;
  action: 'initialized' | 'unchanged';
}

/** Clean-install project storage: binding + central store + record + schema 2 layout. */
export function initializeProjectStorage(
  runtime: Runtime,
  project: string,
): ProjectStorageInitialization {
  assertRuntimeCanMutate(runtime);
  const target = canonicalProjectRoot(project);
  if (!existsSync(target) || !statSync(target).isDirectory()) {
    throw new Error(`Project path does not exist or is not a directory: ${target}`);
  }
  const binding = ensureProjectBinding({
    stateRoot: runtime.stateRoot,
    projectRoot: target,
    remoteUrls: readProjectRemoteUrls(target),
  });
  initializeCentralStore(runtime);
  ensureCentralProjectRecord(runtime, binding.projectId);
  const root = centralProjectMemoryRoot(runtime, binding.projectId);
  const initialization = initializeStorageRoot(root);
  return { root, projectId: binding.projectId, action: initialization.action };
}

export interface StorageTransaction {
  root: string;
  db: SqliteConnection;
  scope: StorageScope;
  now: string;
}

/** Write boundary: root lock + initialized managed layout + open schema 2 DB. */
export function withStorageTransaction<T>(
  runtime: Runtime,
  scopeInput: string,
  operation: (transaction: StorageTransaction) => T,
  { inheritedLockKeys = [] }: { inheritedLockKeys?: string[] } = {},
): T {
  assertRuntimeCanMutate(runtime);
  const scope = resolveStorageScope(runtime, scopeInput);
  if (scope.rootKind === 'project') {
    assertProjectMemoryContextWritable(scope.context);
  }
  return withMemoryLock(
    scope.root,
    () => {
      initializeStorageRootUnlocked(scope.root);
      const db = openStorageDb(scope.root);
      try {
        return operation({ root: scope.root, db, scope, now: new Date().toISOString() });
      } finally {
        db.close();
      }
    },
    inheritedLockKeys,
    { directoryMode: storageDirectoryMode },
  );
}

/** Read boundary: managed layout required; never initializes or repairs. */
export function withStorageRead<T>(
  runtime: Runtime,
  scopeInput: string,
  operation: (db: SqliteConnection, scope: StorageScope) => T,
): T {
  const scope = resolveStorageScope(runtime, scopeInput);
  const layout = detectStorageLayout(scope.root);
  if (layout !== 'managed') {
    throw new StorageFailureError(
      layout === 'legacy' ? 'storage-inconsistent' : 'layout-occupied',
      `Memory root is not a managed schema 2 layout: ${scope.root}`,
    );
  }
  const db = openStorageDb(scope.root, { readOnly: true });
  try {
    return operation(db, scope);
  } finally {
    db.close();
  }
}
