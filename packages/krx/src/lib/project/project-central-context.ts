import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { sameCanonicalPath } from '@kyrbis/shared/filesystem/path';
import { assertRuntimeCanMutate } from '../../runtime.js';
import type { Runtime } from '../../types.js';
import {
  centralProjectMemoryRoot,
  centralProjectRecordPath,
  ensureCentralProjectRecord,
  initializeCentralStore,
  readCentralStoreManifest,
} from '../memory/project/central-store.js';
import {
  ensureProjectBindingWithOwnership,
  listProjectBindings,
  removeProjectBinding,
} from '../memory/project/project-binding.js';
import {
  canonicalProjectRoot,
  resolveProjectMemoryContext,
} from '../memory/project/project-memory-context.js';
import {
  bindingPath,
  type ProjectBinding,
  readProjectBinding,
} from '../memory/project/project-registry-files.js';
import { readProjectRemoteUrls } from '../workspace/project-remotes.js';
import {
  assertProjectionPathAvailable,
  initializeMemorySkeleton,
  removeCreatedFile,
} from './project-memory-skeleton.js';

export interface ProjectMemoryIdentityOptions {
  projectId?: string;
  identityHint?: {
    projectId: string;
    displayName: string;
    remoteAliases: string[];
  };
}

export interface EnsuredCentralContext {
  binding: ProjectBinding;
  memoryRoot: string;
  created: string[];
  rollback: () => void;
  /** Exact-match-guarded restore of only the skeleton files this call created. */
  rollbackSkeleton: (errors: string[]) => void;
}

/**
 * The single central initialization owner: ensure binding → central store →
 * project record → empty central Memory skeleton. Every step is idempotent and
 * verifies existing content instead of overwriting it. A failure rolls back
 * exactly the artifacts this call created; shared registry identity files
 * (store.json, identities) are reusable metadata and stay in place.
 */
export function ensureCentralProjectContext(
  runtime: Runtime,
  input: string,
  { projectId, identityHint }: ProjectMemoryIdentityOptions = {},
): EnsuredCentralContext {
  assertRuntimeCanMutate(runtime);
  const target = canonicalProjectRoot(input);
  if (!existsSync(target) || !statSync(target).isDirectory()) {
    throw new Error(`Project path does not exist or is not a directory: ${target}`);
  }
  assertProjectionPathAvailable(runtime, target);
  const { binding, created: bindingCreated } = ensureProjectBindingWithOwnership({
    stateRoot: runtime.stateRoot,
    projectRoot: target,
    remoteUrls: readProjectRemoteUrls(target),
    ...(projectId === undefined ? {} : { projectId }),
    ...(identityHint === undefined ? {} : { identityHint }),
  });
  const recordPath = centralProjectRecordPath(runtime, binding.projectId);
  const recordExisted = existsSync(recordPath);
  if (!bindingCreated) {
    // A bound checkout whose store went missing is a conflict: never silently
    // recreate an empty store under an existing identity.
    const manifest = readCentralStoreManifest(runtime);
    if (!manifest || manifest.storeId !== binding.storeId) {
      throw new Error('Project Memory context is conflict: the central store is unavailable');
    }
  }
  const created: string[] = [];
  const rollbackSteps: Array<(errors: string[]) => void> = [];
  if (bindingCreated) created.push(bindingPath(runtime.stateRoot, target));
  const rollback = () => {
    const errors: string[] = [];
    for (const step of [...rollbackSteps].reverse()) step(errors);
    // Only a binding this call created inside the registry lock may be removed;
    // a binding another process created is never rolled back from under it.
    if (bindingCreated) {
      try {
        if (readProjectBinding(runtime.stateRoot, target)) {
          removeProjectBinding(runtime.stateRoot, target, binding);
        }
      } catch {
        errors.push(bindingPath(runtime.stateRoot, target));
      }
    }
    if (errors.length > 0) {
      throw new Error(
        `Central project initialization rollback was incomplete; unresolved paths: ${errors.join('; ')}`,
      );
    }
  };
  try {
    const store = initializeCentralStore(runtime);
    if (store.action === 'initialized') {
      const manifestPath = join(store.storeRoot, '.kyrbis-store.json');
      const manifestContent = `${JSON.stringify(
        { schemaVersion: 1, storeId: store.storeId, createdAt: store.createdAt },
        null,
        2,
      )}\n`;
      created.push(manifestPath);
      rollbackSteps.push((errors) => {
        // The manifest is shared: only remove it when no project binding remains.
        if (listProjectBindings(runtime.stateRoot).length === 0) {
          removeCreatedFile(manifestPath, manifestContent, errors);
        }
      });
    }
    const record = ensureCentralProjectRecord(runtime, binding.projectId);
    if (record.action === 'initialized') {
      created.push(recordPath);
      rollbackSteps.push((errors) => {
        if (!recordExisted) {
          removeCreatedFile(recordPath, `${JSON.stringify(record.record, null, 2)}\n`, errors);
        }
      });
    }
    const memoryRoot = centralProjectMemoryRoot(runtime, binding.projectId);
    if (sameCanonicalPath(memoryRoot, runtime.memoryHome)) {
      throw new Error(`Project memory root collides with global memory: ${memoryRoot}`);
    }
    const skeleton = initializeMemorySkeleton(runtime, target, memoryRoot);
    created.push(...skeleton.created);
    rollbackSteps.push(skeleton.rollback);
    const context = resolveProjectMemoryContext(runtime, target);
    if (context.resolution !== 'bound' || !context.binding) {
      throw new Error(`Project Memory context is ${context.resolution} after initialization`);
    }
    return { binding, memoryRoot, created, rollback, rollbackSkeleton: skeleton.rollback };
  } catch (error) {
    // Lock contention means another process owns this same context: its
    // artifacts are shared and must not be rolled back from under it.
    const contention = /being updated by another process|Lock file is already being held/i.test(
      String(error),
    );
    if (contention) throw error;
    try {
      rollback();
    } catch (rollbackError) {
      throw new Error(
        `Central project initialization failed and rollback was incomplete: ${String(error)}; ${String(rollbackError)}`,
        { cause: error instanceof Error ? error : undefined },
      );
    }
    throw error;
  }
}
