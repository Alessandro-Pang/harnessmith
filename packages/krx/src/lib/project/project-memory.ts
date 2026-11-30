import { existsSync, statSync } from 'node:fs';
import { assertSafePath } from '@kyrbis/shared/filesystem/path';
import type { Runtime } from '../../types.js';
import { withMemoryLock } from '../filesystem/locking/memory-lock.js';
import {
  assertProjectMemoryContextWritable,
  canonicalProjectRoot,
  type ProjectMemoryContext,
  resolveProjectMemoryContext,
} from '../memory/project/project-memory-context.js';
import { storageCheck } from '../memory/storage/check/storage-check.js';
import {
  type EnsuredCentralContext,
  ensureCentralProjectContext,
  type ProjectMemoryIdentityOptions,
} from './project-central-context.js';
import { assertProjectionPathAvailable } from './project-memory-skeleton.js';
import { createProjectProjection } from './project-projection.js';

export { ensureCentralProjectContext } from './project-central-context.js';

export interface ProjectMemoryInitialization {
  context: ProjectMemoryContext;
  memoryRoot: string;
  created: string[];
}

export interface ProjectMemoryTransactionOptions extends ProjectMemoryIdentityOptions {
  /** Create the controlled root projection after central initialization. */
  projection?: boolean;
}

export function withProjectMemoryTransaction<T>(
  runtime: Runtime,
  input: string,
  operation: (initialization: ProjectMemoryInitialization) => T,
  { projectId, identityHint, projection = false }: ProjectMemoryTransactionOptions = {},
): T {
  const target = canonicalProjectRoot(input);
  if (!existsSync(target) || !statSync(target).isDirectory()) {
    throw new Error(`Project path does not exist or is not a directory: ${target}`);
  }
  assertProjectionPathAvailable(runtime, target);
  const ensured: EnsuredCentralContext = ensureCentralProjectContext(runtime, target, {
    ...(projectId === undefined ? {} : { projectId }),
    ...(identityHint === undefined ? {} : { identityHint }),
  });
  const memoryRoot = ensured.memoryRoot;
  assertSafePath(memoryRoot, memoryRoot);
  try {
    const result = withMemoryLock(memoryRoot, () => {
      // Re-verify the context inside the owning lock before any operation write.
      const context = resolveProjectMemoryContext(runtime, target);
      assertProjectMemoryContextWritable(context);
      if (context.resolution !== 'bound' || !context.binding) {
        throw new Error(`Project Memory context is ${context.resolution}`);
      }
      // Schema 2 gate: SQLite integrity, DB↔body consistency and the recovery
      // scene. Legacy frontmatter is never scanned; repair only happens through
      // the explicit `memory recover` owner.
      const check = storageCheck(memoryRoot);
      if (!check.valid) {
        throw new Error(
          `Memory check failed: ${check.issues.length} issue(s); typed writers are closed until the listed documents are repaired (krx memory recover)`,
        );
      }
      return operation({ context, memoryRoot, created: ensured.created });
    });
    if (projection) createProjectProjection(runtime, target);
    return result;
  } catch (error) {
    // Only tear initialization down when the context never became usable;
    // durable operation content owns its own recovery journals. When the
    // context is bound, restore just the skeleton files this call created
    // (exact-match guarded) so a failed verifier leaves no scaffolding.
    let contextBound = false;
    try {
      contextBound = resolveProjectMemoryContext(runtime, target).resolution === 'bound';
    } catch {
      contextBound = false;
    }
    if (contextBound) {
      const rollbackErrors: string[] = [];
      ensured.rollbackSkeleton(rollbackErrors);
      if (rollbackErrors.length > 0) {
        throw new Error(
          `Project memory rollback was incomplete: ${String(error)}; unresolved recovery path: ${rollbackErrors.join('; ')}`,
          { cause: error instanceof Error ? error : undefined },
        );
      }
    } else {
      try {
        ensured.rollback();
      } catch {
        // The original failure stays authoritative; unresolved paths are
        // reported by the rollback owner when it can still run.
      }
    }
    throw error;
  }
}

export function initializeProjectMemory(
  runtime: Runtime,
  input = '.',
  options: ProjectMemoryTransactionOptions = {},
): ProjectMemoryInitialization {
  return withProjectMemoryTransaction(runtime, input, (initialization) => initialization, options);
}

export function verifyProjectMemory(runtime: Runtime, projectRoot: string) {
  const context = resolveProjectMemoryContext(runtime, projectRoot);
  assertProjectMemoryContextWritable(context);
  if (context.resolution !== 'bound') {
    throw new Error('Project Memory context is not bound to a central store');
  }
  const report = storageCheck(context.memoryRoot);
  if (!report.valid) {
    throw new Error(
      `Memory check failed: ${report.issues.length} issue(s); typed writers are closed until the listed documents are repaired (krx memory recover)`,
    );
  }
  return {
    valid: true,
    rootKind: context.rootKind,
    resolution: context.resolution,
    memoryRoot: context.memoryRoot,
    projectId: context.projectId,
  };
}
