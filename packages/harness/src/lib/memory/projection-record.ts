import { existsSync, lstatSync, type Stats } from 'node:fs';
import { basename, join } from 'node:path';
import type { Runtime } from '../../types.js';
import { readBoundedRegularFile } from '../filesystem/bounded-file.js';
import { sameCanonicalPath } from '../filesystem/safe-path.js';
import {
  backupRegistryRoot,
  bindingPath,
  type ProjectBinding,
} from '../memory/project-registry-files.js';

export interface ProjectionRecord {
  schemaVersion: 1;
  projectionId: string;
  projectId: string;
  storeId: string;
  projectRoot: string;
  targetPath: string;
  createdAt: string;
}

export function projectionRecordPath(stateRoot: string, projectRoot: string): string {
  return join(
    backupRegistryRoot(stateRoot),
    'projections',
    basename(bindingPath(stateRoot, projectRoot)),
  );
}

export function readProjectionRecord(
  stateRoot: string,
  projectRoot: string,
): ProjectionRecord | undefined {
  const path = projectionRecordPath(stateRoot, projectRoot);
  if (!existsSync(path)) return undefined;
  const record = JSON.parse(
    readBoundedRegularFile(path, { maxBytes: 64 * 1024, subject: 'Projection record' }).content,
  ) as Record<string, unknown>;
  if (
    record.schemaVersion !== 1 ||
    typeof record.projectionId !== 'string' ||
    !/^projection_[a-f0-9-]+$/.test(record.projectionId) ||
    typeof record.projectId !== 'string' ||
    typeof record.storeId !== 'string' ||
    record.projectRoot !== projectRoot ||
    typeof record.targetPath !== 'string' ||
    typeof record.createdAt !== 'string'
  ) {
    throw new Error('Invalid projection record');
  }
  return record as unknown as ProjectionRecord;
}

export type ProjectionLinkState = 'missing' | 'legacy-directory' | 'valid' | 'conflict';

/**
 * Distinguishes an ignorable legacy directory or absent link from a real
 * projection symlink. Only a recorded, canonically matching symlink is a
 * valid projection; missing links and legacy directories are not projections.
 */
export function projectionLinkState(
  runtime: Runtime,
  binding: ProjectBinding,
  targetMemoryRoot: string,
): ProjectionLinkState {
  const link = join(binding.projectRoot, '.agent-docs');
  let entry: Stats;
  try {
    entry = lstatSync(link);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'missing';
    throw error;
  }
  if (!entry.isSymbolicLink()) return entry.isDirectory() ? 'legacy-directory' : 'conflict';
  let record: ProjectionRecord | undefined;
  try {
    record = readProjectionRecord(runtime.stateRoot, binding.projectRoot);
  } catch {
    return 'conflict';
  }
  if (
    !record ||
    record.projectId !== binding.projectId ||
    record.storeId !== binding.storeId ||
    record.targetPath !== targetMemoryRoot
  ) {
    return 'conflict';
  }
  return sameCanonicalPath(link, targetMemoryRoot) && sameCanonicalPath(record.targetPath, link)
    ? 'valid'
    : 'conflict';
}

/**
 * Context-level conflict detection: an absent link or an ignorable legacy
 * directory does not conflict with central storage; a foreign or retargeted
 * symlink does.
 */
export function projectionLinkMatches(
  runtime: Runtime,
  binding: ProjectBinding,
  targetMemoryRoot: string,
): boolean {
  return projectionLinkState(runtime, binding, targetMemoryRoot) !== 'conflict';
}
