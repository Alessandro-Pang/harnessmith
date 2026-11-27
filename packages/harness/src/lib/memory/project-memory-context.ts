import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Runtime } from '../../types.js';
import { gitRoot } from '../filesystem/git.js';
import { assertSafePath } from '../filesystem/safe-path.js';
import {
  centralProjectMemoryRoot,
  projectMemoryStoreRoot,
  readCentralProjectRecord,
  readCentralStoreManifest,
} from './central-store.js';
import { type ProjectBinding, readProjectBinding } from './project-registry-files.js';
import { projectionLinkMatches } from './projection-record.js';

export type ProjectMemoryRootKind = 'legacy-project' | 'central-project' | 'global-personal';
type ProjectMemoryResolution =
  | 'legacy'
  | 'bound'
  | 'inferred'
  | 'unbound'
  | 'ambiguous'
  | 'conflict';

export interface ProjectMemoryContext {
  rootKind: ProjectMemoryRootKind;
  projectRoot: string | null;
  projectId: string | null;
  workspaceId: string | null;
  memoryRoot: string;
  storeId: string | null;
  storeRoot: string | null;
  binding: ProjectBinding | null;
  resolution: ProjectMemoryResolution;
}

function globalContext(runtime: Runtime): ProjectMemoryContext {
  return {
    rootKind: 'global-personal',
    projectRoot: null,
    projectId: null,
    workspaceId: null,
    memoryRoot: runtime.memoryHome,
    storeId: null,
    storeRoot: null,
    binding: null,
    resolution: 'legacy',
  };
}

function legacyContext(projectRoot: string, binding: ProjectBinding | null): ProjectMemoryContext {
  const memoryRoot = join(projectRoot, '.agent-docs');
  assertSafePath(memoryRoot, memoryRoot);
  const initialized =
    existsSync(join(memoryRoot, 'README.md')) && existsSync(join(memoryRoot, 'core.md'));
  return {
    rootKind: 'legacy-project',
    projectRoot,
    projectId: binding?.projectId ?? null,
    workspaceId: binding?.workspaceId ?? null,
    memoryRoot,
    storeId: binding?.storeId ?? null,
    storeRoot: null,
    binding,
    resolution: binding ? 'bound' : initialized ? 'legacy' : 'unbound',
  };
}

function centralContext(
  runtime: Runtime,
  projectRoot: string,
  binding: ProjectBinding,
): ProjectMemoryContext {
  const storeRoot = projectMemoryStoreRoot(runtime);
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
    storeRoot,
    binding,
    resolution: valid ? 'bound' : 'conflict',
  };
}

export function resolveProjectMemoryContext(runtime: Runtime, input = '.'): ProjectMemoryContext {
  if (input === 'global') return globalContext(runtime);
  const requested = resolve(input);
  const projectRoot = gitRoot(requested) || requested;
  const binding = readProjectBinding(runtime.stateRoot, projectRoot) ?? null;
  if (binding?.memoryLayout === 'central') return centralContext(runtime, projectRoot, binding);
  return legacyContext(projectRoot, binding);
}

export function assertProjectMemoryContextWritable(context: ProjectMemoryContext): void {
  if (context.resolution === 'conflict' || context.resolution === 'ambiguous') {
    throw new Error(`Project Memory context is ${context.resolution}`);
  }
}
