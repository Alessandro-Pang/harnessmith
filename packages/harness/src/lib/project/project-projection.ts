import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, readdirSync, renameSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { assertRuntimeCanMutate } from '../../runtime.js';
import type { Runtime } from '../../types.js';
import { atomicWrite } from '../filesystem/files.js';
import { sameCanonicalPath } from '../filesystem/safe-path.js';
import { readCentralProjectRecord, readCentralStoreManifest } from '../memory/central-store.js';
import { resolveProjectMemoryContext } from '../memory/project-memory-context.js';
import { type ProjectBinding, readProjectBinding } from '../memory/project-registry-files.js';
import {
  projectionLinkMatches,
  projectionLinkState,
  projectionRecordPath,
  readProjectionRecord,
} from '../memory/projection-record.js';

function isRecoverableLink(link: string, targetMemoryRoot: string): boolean {
  try {
    return lstatSync(link).isSymbolicLink() && sameCanonicalPath(link, targetMemoryRoot);
  } catch {
    return false;
  }
}

function writeProjectionRecord(
  runtime: Runtime,
  projectRoot: string,
  binding: ProjectBinding,
  targetPath: string,
): void {
  const record = {
    schemaVersion: 1 as const,
    projectionId: `projection_${randomUUID()}`,
    projectId: binding.projectId,
    storeId: binding.storeId,
    projectRoot,
    targetPath,
    createdAt: new Date().toISOString(),
  };
  atomicWrite(
    projectionRecordPath(runtime.stateRoot, projectRoot),
    `${JSON.stringify(record, null, 2)}\n`,
    0o600,
  );
}

function cleanOrphanedProjectionTemps(projectRoot: string, targetMemoryRoot: string): void {
  for (const entry of readdirSync(projectRoot, { withFileTypes: true })) {
    if (!entry.name.startsWith('.agent-docs.projection-') || !entry.isSymbolicLink()) continue;
    const orphan = join(projectRoot, entry.name);
    if (sameCanonicalPath(orphan, targetMemoryRoot)) rmSync(orphan, { force: true });
  }
}

function assertVerifiedCentralStore(runtime: Runtime, binding: ProjectBinding): void {
  if (
    readCentralStoreManifest(runtime)?.storeId !== binding.storeId ||
    readCentralProjectRecord(runtime, binding.projectId)?.projectId !== binding.projectId
  ) {
    throw new Error('Projection requires a verified central project Memory context');
  }
}

export function createProjectProjection(runtime: Runtime, projectRoot: string) {
  assertRuntimeCanMutate(runtime);
  const context = resolveProjectMemoryContext(runtime, projectRoot);
  if (
    context.rootKind !== 'central-project' ||
    context.resolution === 'conflict' ||
    !context.binding
  ) {
    // A crash can leave the link published without its record; that conflict
    // is recoverable only when the store identity still verifies.
    if (
      context.rootKind !== 'central-project' ||
      !context.binding ||
      !isRecoverableLink(join(projectRoot, '.agent-docs'), context.memoryRoot)
    ) {
      throw new Error('Projection requires a verified central project Memory context');
    }
    assertVerifiedCentralStore(runtime, context.binding);
  }
  const binding = context.binding;
  const link = join(projectRoot, '.agent-docs');
  const state = projectionLinkState(runtime, binding, context.memoryRoot);
  if (state === 'valid') {
    return { action: 'unchanged' as const, valid: true, targetPath: context.memoryRoot };
  }
  if (state === 'legacy-directory') {
    throw new Error('Projection link path is occupied by a legacy Memory directory');
  }
  if (state === 'conflict') {
    if (!isRecoverableLink(link, context.memoryRoot)) {
      throw new Error('Projection link already exists or has a different identity');
    }
    writeProjectionRecord(runtime, projectRoot, binding, context.memoryRoot);
    if (!projectionLinkMatches(runtime, binding, context.memoryRoot)) {
      throw new Error('Projection identity verification failed');
    }
    return { action: 'created' as const, valid: true, targetPath: context.memoryRoot };
  }
  cleanOrphanedProjectionTemps(projectRoot, context.memoryRoot);
  const temporary = join(projectRoot, `.agent-docs.projection-${randomUUID()}`);
  symlinkSync(context.memoryRoot, temporary, 'dir');
  renameSync(temporary, link);
  try {
    writeProjectionRecord(runtime, projectRoot, binding, context.memoryRoot);
    if (!projectionLinkMatches(runtime, binding, context.memoryRoot)) {
      throw new Error('Projection identity verification failed');
    }
  } catch (error) {
    rmSync(link, { force: true });
    rmSync(projectionRecordPath(runtime.stateRoot, projectRoot), { force: true });
    throw error;
  }
  return { action: 'created' as const, valid: true, targetPath: context.memoryRoot };
}

export function removeProjectProjection(runtime: Runtime, projectRoot: string) {
  assertRuntimeCanMutate(runtime);
  const binding = readProjectBinding(runtime.stateRoot, projectRoot);
  if (!binding) throw new Error('Projection requires a project binding');
  const context = resolveProjectMemoryContext(runtime, projectRoot);
  const link = join(projectRoot, '.agent-docs');
  const recordPath = projectionRecordPath(runtime.stateRoot, projectRoot);
  const state = projectionLinkState(runtime, binding, context.memoryRoot);
  if (state === 'missing') {
    const hadRecord = existsSync(recordPath);
    rmSync(recordPath, { force: true });
    return { action: hadRecord ? ('removed' as const) : ('unchanged' as const), valid: true };
  }
  if (state === 'legacy-directory') {
    throw new Error('Projection identity mismatch; refusing to remove a legacy Memory directory');
  }
  if (state === 'conflict' && !isRecoverableLink(link, context.memoryRoot)) {
    throw new Error('Projection identity mismatch; refusing to remove the link');
  }
  rmSync(link, { force: true });
  rmSync(recordPath, { force: true });
  return { action: 'removed' as const, valid: true };
}

export function projectProjectionStatus(runtime: Runtime, projectRoot: string) {
  const binding = readProjectBinding(runtime.stateRoot, projectRoot);
  const context = resolveProjectMemoryContext(runtime, projectRoot);
  let hasRecord = false;
  try {
    hasRecord = Boolean(readProjectionRecord(runtime.stateRoot, projectRoot));
  } catch {
    hasRecord = false;
  }
  return {
    valid: binding ? projectionLinkState(runtime, binding, context.memoryRoot) === 'valid' : false,
    hasRecord,
    linkPath: join(projectRoot, '.agent-docs'),
    targetPath: context.memoryRoot,
    resolution: context.resolution,
  };
}
