import { existsSync, lstatSync, rmSync, type Stats } from 'node:fs';
import { basename, join } from 'node:path';
import { atomicWrite } from '@harnessmith/shared/filesystem/atomic-write';
import {
  assertSafePath,
  canonicalPath,
  sameCanonicalPath,
} from '@harnessmith/shared/filesystem/path';
import type { Runtime } from '../../../types.js';
import { readBoundedRegularFile } from '../../filesystem/bounded-file.js';
import { backupRegistryRoot, bindingPath, type ProjectBinding } from './project-registry-files.js';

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
  const canonical = canonicalPath(projectRoot);
  const path = projectionRecordPath(stateRoot, canonical);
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
    record.projectRoot !== canonical ||
    typeof record.targetPath !== 'string' ||
    typeof record.createdAt !== 'string'
  ) {
    throw new Error('Invalid projection record');
  }
  return record as unknown as ProjectionRecord;
}

export type ProjectionLinkState = 'missing' | 'occupied' | 'valid' | 'conflict';

/**
 * Distinguishes an occupied path or absent link from a real projection
 * symlink. Only a recorded, canonically matching symlink is a valid
 * projection; missing links and occupied directories are not projections.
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
  if (!entry.isSymbolicLink()) return entry.isDirectory() ? 'occupied' : 'conflict';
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
 * Context-level conflict detection: an absent link or an occupied directory
 * does not conflict with central storage; a foreign or retargeted symlink
 * does.
 */
export function projectionLinkMatches(
  runtime: Runtime,
  binding: ProjectBinding,
  targetMemoryRoot: string,
): boolean {
  return projectionLinkState(runtime, binding, targetMemoryRoot) !== 'conflict';
}

/** Safe owner for writing a projection record under the registry root. */
export function writeProjectionRecord(stateRoot: string, record: ProjectionRecord): void {
  const path = projectionRecordPath(stateRoot, record.projectRoot);
  assertSafePath(backupRegistryRoot(stateRoot), path);
  if (existsSync(path)) {
    const entry = lstatSync(path);
    if (!entry.isFile() || entry.isSymbolicLink() || entry.nlink !== 1) {
      throw new Error(`Unsafe projection record file: ${path}`);
    }
  }
  atomicWrite(path, `${JSON.stringify(record, null, 2)}\n`, 0o600);
}

/** Safe owner for deleting a projection record; never touches other paths. */
export function removeProjectionRecord(stateRoot: string, projectRoot: string): void {
  const path = projectionRecordPath(stateRoot, projectRoot);
  assertSafePath(backupRegistryRoot(stateRoot), path);
  if (existsSync(path)) {
    const entry = lstatSync(path);
    if (!entry.isFile() || entry.isSymbolicLink() || entry.nlink !== 1) {
      throw new Error(`Unsafe projection record file: ${path}`);
    }
  }
  rmSync(path, { force: true });
}
