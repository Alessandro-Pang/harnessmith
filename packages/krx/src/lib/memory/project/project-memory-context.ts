import { existsSync, lstatSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { assertSafePath, canonicalPath } from '@kyrbis/shared/filesystem/path';
import type { Runtime } from '../../../types.js';
import { gitRoot } from '../../filesystem/git/git.js';
import {
  centralProjectMemoryRoot,
  readCentralProjectRecord,
  readCentralStoreManifest,
} from './central-store.js';
import { parseMemoryScope } from './memory-scope.js';
import { type ProjectBinding, readProjectBinding } from './project-registry-files.js';
import { projectionLinkMatches } from './projection-record.js';

export type ProjectMemoryRootKind = 'central-project' | 'global-personal';
type ProjectMemoryResolution = 'bound' | 'unbound' | 'conflict';

export interface ProjectMemoryContext {
  rootKind: ProjectMemoryRootKind;
  projectRoot: string | null;
  projectId: string | null;
  workspaceId: string | null;
  memoryRoot: string;
  storeId: string | null;
  binding: ProjectBinding | null;
  resolution: ProjectMemoryResolution;
}

/** Canonical checkout root for any project input (`.` included). */
export function canonicalProjectRoot(input: string): string {
  const requested = resolve(input);
  return canonicalPath(gitRoot(requested) || requested);
}

function globalContext(runtime: Runtime): ProjectMemoryContext {
  return {
    rootKind: 'global-personal',
    projectRoot: null,
    projectId: null,
    workspaceId: null,
    memoryRoot: runtime.memoryHome,
    storeId: null,
    binding: null,
    resolution: 'unbound',
  };
}

/**
 * Without a binding there is no central Memory yet. The reported root is only
 * the prospective projection path; an occupied real directory or an
 * unrecorded link is a fail-closed conflict and is never read as Memory.
 */
function unboundContext(projectRoot: string): ProjectMemoryContext {
  const memoryRoot = join(projectRoot, '.agent-docs');
  let occupied = false;
  try {
    occupied = !lstatSync(memoryRoot).isSymbolicLink() || !existsSync(memoryRoot);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  return {
    rootKind: 'central-project',
    projectRoot,
    projectId: null,
    workspaceId: null,
    memoryRoot,
    storeId: null,
    binding: null,
    resolution: occupied ? 'conflict' : 'unbound',
  };
}

function centralContext(
  runtime: Runtime,
  projectRoot: string,
  binding: ProjectBinding,
): ProjectMemoryContext {
  const memoryRoot = centralProjectMemoryRoot(runtime, binding.projectId);
  assertSafePath(memoryRoot, memoryRoot);
  const manifest = readCentralStoreManifest(runtime);
  const record = readCentralProjectRecord(runtime, binding.projectId);
  const valid = Boolean(
    existsSync(memoryRoot) &&
      manifest?.storeId === binding.storeId &&
      record?.projectId === binding.projectId &&
      projectionLinkMatches(runtime, binding, memoryRoot),
  );
  return {
    rootKind: 'central-project',
    projectRoot,
    projectId: binding.projectId,
    workspaceId: binding.workspaceId,
    memoryRoot,
    storeId: binding.storeId,
    binding,
    resolution: valid ? 'bound' : 'conflict',
  };
}

export function resolveProjectMemoryContext(runtime: Runtime, input = '.'): ProjectMemoryContext {
  const parsed = parseMemoryScope(input, {}, 'krx memory');
  if (parsed.kind === 'global' || parsed.kind === 'shared') return globalContext(runtime);
  const projectRoot = canonicalProjectRoot(parsed.path);
  const binding = readProjectBinding(runtime.stateRoot, projectRoot) ?? null;
  if (binding) return centralContext(runtime, projectRoot, binding);
  return unboundContext(projectRoot);
}

export function assertProjectMemoryContextWritable(context: ProjectMemoryContext): void {
  if (context.resolution === 'conflict') {
    throw new Error(`Project Memory context is ${context.resolution}`);
  }
}
