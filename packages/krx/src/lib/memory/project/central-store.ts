import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { atomicWrite } from '@kyrbis/shared/filesystem/atomic-write';
import {
  assertSafePath,
  canonicalPath,
  isPathInside,
  sameCanonicalPath,
} from '@kyrbis/shared/filesystem/path';
import projectRecordSchema from '../../../../../../template/skills/krx-harness/assets/schemas/project-record.schema.json' with {
  type: 'json',
};
import projectStoreManifestSchema from '../../../../../../template/skills/krx-harness/assets/schemas/project-store-manifest.schema.json' with {
  type: 'json',
};
import { assertRuntimeCanMutate } from '../../../runtime.js';
import type { Runtime } from '../../../types.js';
import { readBoundedRegularFile } from '../../filesystem/bounded-file.js';
import { withMemoryLock } from '../../filesystem/locking/memory-lock.js';
import { assertMatchesSchema, compileJsonSchema } from '../../schema/assert-json-schema.js';
import { ensureBackupStore, readProjectIdentity } from './project-binding.js';

const storeManifestValidator = compileJsonSchema(projectStoreManifestSchema);
const projectRecordValidator = compileJsonSchema(projectRecordSchema);

export interface CentralStoreManifest {
  schemaVersion: 1;
  storeId: string;
  createdAt: string;
}

export function projectMemoryStoreRoot(runtime: Runtime): string {
  return runtime.projectMemoryStore ?? join(runtime.harnessHome, 'project-memory');
}

/**
 * Every central-store path is containment-checked against the configured store
 * root, so a symlinked `projects` ancestor can never redirect records, SQLite
 * files or Memory bodies outside the store the runtime reports as bound.
 */
function centralPath(runtime: Runtime, ...segments: string[]): string {
  const root = projectMemoryStoreRoot(runtime);
  const target = join(root, ...segments);
  assertSafePath(root, target);
  return target;
}

function manifestPath(runtime: Runtime): string {
  return centralPath(runtime, '.kyrbis-store.json');
}

function validateManifest(value: unknown): CentralStoreManifest {
  assertMatchesSchema('Central store manifest', storeManifestValidator, value);
  if (typeof value !== 'object' || value === null)
    throw new Error('Invalid central store manifest');
  const record = value as Record<string, unknown>;
  if (
    record.schemaVersion !== 1 ||
    typeof record.storeId !== 'string' ||
    !/^store_[a-f0-9-]+$/.test(record.storeId) ||
    typeof record.createdAt !== 'string'
  ) {
    throw new Error('Invalid central store manifest');
  }
  return record as unknown as CentralStoreManifest;
}

export function readCentralStoreManifest(runtime: Runtime): CentralStoreManifest | undefined {
  const path = manifestPath(runtime);
  if (!existsSync(path)) return undefined;
  return validateManifest(
    JSON.parse(
      readBoundedRegularFile(path, { maxBytes: 64 * 1024, subject: 'Central store manifest' })
        .content,
    ),
  );
}

export function initializeCentralStore(runtime: Runtime) {
  assertRuntimeCanMutate(runtime);
  const storeRoot = projectMemoryStoreRoot(runtime);
  const canonicalStore = canonicalPath(storeRoot);
  const canonicalGlobal = canonicalPath(runtime.memoryHome);
  if (
    sameCanonicalPath(canonicalStore, canonicalGlobal) ||
    isPathInside(canonicalGlobal, canonicalStore) ||
    isPathInside(canonicalStore, canonicalGlobal)
  ) {
    throw new Error('Project Memory store must be separate from global personal Memory');
  }
  const registry = ensureBackupStore(runtime.stateRoot);
  return withMemoryLock(
    storeRoot,
    () => {
      const existing = readCentralStoreManifest(runtime);
      if (existing) {
        if (existing.storeId !== registry.storeId) {
          throw new Error('Central store and backup registry identities do not match');
        }
        return { action: 'unchanged' as const, storeRoot, ...existing };
      }
      const manifest: CentralStoreManifest = {
        schemaVersion: 1,
        storeId: registry.storeId,
        createdAt: new Date().toISOString(),
      };
      atomicWrite(manifestPath(runtime), `${JSON.stringify(manifest, null, 2)}\n`, 0o600);
      return { action: 'initialized' as const, storeRoot, ...manifest };
    },
    [],
    { directoryMode: 0o700 },
  );
}

export function centralProjectMemoryRoot(runtime: Runtime, projectId: string): string {
  return centralPath(runtime, 'projects', projectId, 'agent-docs');
}

/**
 * Independent Task v4 store root (design §4.4): file-based ledgers, progress
 * and work-state routing live beside the schema 2 Memory root, never inside
 * the managed SQLite layout and never inside the Memory DB.
 */
export function centralProjectTaskRoot(runtime: Runtime, projectId: string): string {
  return centralPath(runtime, 'projects', projectId, 'tasks');
}

export function centralProjectRecordPath(runtime: Runtime, projectId: string): string {
  return centralPath(runtime, 'projects', projectId, 'project.json');
}

export interface CentralProjectRecord {
  schemaVersion: 1;
  projectId: string;
  displayName: string;
  remoteAliases: string[];
}

export function readCentralProjectRecord(
  runtime: Runtime,
  projectId: string,
): CentralProjectRecord | undefined {
  const path = centralProjectRecordPath(runtime, projectId);
  if (!existsSync(path)) return undefined;
  const value = JSON.parse(
    readBoundedRegularFile(path, { maxBytes: 64 * 1024, subject: 'Central project record' })
      .content,
  ) as unknown;
  assertMatchesSchema('Central project record', projectRecordValidator, value);
  return value as CentralProjectRecord;
}

/**
 * Idempotent record owner: creates `project.json` from the registry identity
 * when missing, verifies an existing record instead of overwriting it, and
 * fails closed when the record belongs to a different project.
 */
export function ensureCentralProjectRecord(
  runtime: Runtime,
  projectId: string,
): { action: 'initialized' | 'unchanged'; record: CentralProjectRecord } {
  assertRuntimeCanMutate(runtime);
  const storeRoot = projectMemoryStoreRoot(runtime);
  return withMemoryLock(
    storeRoot,
    () => {
      const existing = readCentralProjectRecord(runtime, projectId);
      if (existing) {
        if (existing.projectId !== projectId) {
          throw new Error('Central project record does not match the project identity');
        }
        return { action: 'unchanged' as const, record: existing };
      }
      const identity = readProjectIdentity(runtime.stateRoot, projectId);
      const record: CentralProjectRecord = {
        schemaVersion: 1,
        projectId: identity.projectId,
        displayName: identity.displayName,
        remoteAliases: identity.remoteAliases,
      };
      atomicWrite(
        centralProjectRecordPath(runtime, projectId),
        `${JSON.stringify(record, null, 2)}\n`,
        0o600,
      );
      return { action: 'initialized' as const, record };
    },
    [],
    { directoryMode: 0o700 },
  );
}
