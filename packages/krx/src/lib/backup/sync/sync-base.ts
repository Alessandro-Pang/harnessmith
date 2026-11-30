import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { UnsupportedSchemaError } from '@kyrbis/shared/errors/unsupported-schema';
import { atomicWrite } from '@kyrbis/shared/filesystem/atomic-write';
import { assertSafePath } from '@kyrbis/shared/filesystem/path';
import { readBoundedRegularFile } from '../../filesystem/bounded-file.js';
import { withMemoryLock } from '../../filesystem/locking/memory-lock.js';
import { canonicalJsonFile } from '../../memory/storage/canonical-json.js';
import {
  type SyncBase,
  type SyncBaseApplication,
  type SyncBaseEntry,
  type SyncBasePublication,
  syncBasePath,
  syncStateRoot,
  validSyncDigest,
} from './sync-contract.js';
import { triggerSyncTestFault } from './sync-test-faults.js';

function validTypedIdentity(value: unknown): boolean {
  if (value === null) return true;
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return typeof record.type === 'string' && typeof record.kind === 'string';
}

function validBaseEntry(value: unknown): value is SyncBaseEntry {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.key === 'string' &&
    (record.kind === 'record' || record.kind === 'profile') &&
    (record.memoryId === null || typeof record.memoryId === 'string') &&
    (record.profileKey === null || typeof record.profileKey === 'string') &&
    (record.namespace === null || typeof record.namespace === 'string') &&
    validTypedIdentity(record.typedIdentity) &&
    validSyncDigest(record.contentDigest) &&
    (record.parentContentDigest === null || validSyncDigest(record.parentContentDigest)) &&
    typeof record.resourcePath === 'string'
  );
}

function validEntries(value: unknown): value is Record<string, SyncBaseEntry> {
  if (typeof value !== 'object' || value === null) return false;
  return Object.entries(value).every(([key, entry]) => validBaseEntry(entry) && entry.key === key);
}

function validPublication(value: unknown): value is SyncBasePublication {
  if (value === null) return true;
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.deviceId === 'string' &&
    /^dev_[a-f0-9-]+$/.test(record.deviceId) &&
    typeof record.branch === 'string' &&
    typeof record.remoteCommit === 'string' &&
    /^[a-f0-9]{40,64}$/.test(record.remoteCommit) &&
    typeof record.bundleId === 'string' &&
    validSyncDigest(record.sourceDigest) &&
    validSyncDigest(record.bundleDigest) &&
    typeof record.publishedAt === 'string' &&
    validEntries(record.entries)
  );
}

function validApplication(value: unknown): value is SyncBaseApplication {
  if (value === null) return true;
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.bundleId === 'string' &&
    validSyncDigest(record.sourceDigest) &&
    validSyncDigest(record.bundleDigest) &&
    typeof record.appliedAt === 'string' &&
    validEntries(record.entries)
  );
}

function validBase(value: unknown): value is SyncBase {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  if (record.schemaVersion !== 2) {
    throw new UnsupportedSchemaError(
      'Sync base journal',
      record.schemaVersion,
      2,
      'Keep the old base untouched; initialize a new schema 2 base explicitly before syncing.',
    );
  }
  return (
    (record.scope === 'project' || record.scope === 'global') &&
    (record.projectRoot === null || typeof record.projectRoot === 'string') &&
    (record.projectId === null || typeof record.projectId === 'string') &&
    validPublication(record.published) &&
    validApplication(record.applied) &&
    typeof record.updatedAt === 'string'
  );
}

export function readSyncBase(
  stateRoot: string,
  scope: 'project' | 'global',
  projectId?: string,
): SyncBase | undefined {
  const path = syncBasePath(stateRoot, scope, projectId);
  if (!existsSync(path)) return undefined;
  const parsed: unknown = JSON.parse(
    readBoundedRegularFile(path, { maxBytes: 4 * 1024 * 1024, subject: 'Sync base journal' })
      .content,
  );
  if (!validBase(parsed)) throw new Error('Invalid sync base journal');
  return parsed;
}

/**
 * Atomic base write with mandatory re-read verification (design §3.6.4). Any
 * drift between the intended and persisted base fails closed as
 * recovery-required; callers never assume a base advanced.
 */
export function writeSyncBase(stateRoot: string, base: SyncBase): void {
  triggerSyncTestFault('write-sync-base');
  if (!validBase(base)) throw new Error('Invalid sync base journal');
  const path = syncBasePath(stateRoot, base.scope, base.projectId ?? undefined);
  assertSafePath(syncStateRoot(stateRoot), path);
  const serialized = canonicalJsonFile(base);
  atomicWrite(path, serialized, 0o600);
  const reread = readSyncBase(stateRoot, base.scope, base.projectId ?? undefined);
  if (!reread || canonicalJsonFile(reread) !== serialized) {
    throw new Error('Sync base write verification failed: recovery-required');
  }
}

function emptySyncBase(
  scope: 'project' | 'global',
  projectRoot: string | null,
  projectId: string | null,
): SyncBase {
  return {
    schemaVersion: 2,
    scope,
    projectRoot,
    projectId,
    published: null,
    applied: null,
    updatedAt: new Date().toISOString(),
  };
}

/** Advance only the published section; applied stays untouched. */
export function withPublishedBase(
  base: SyncBase | undefined,
  scope: 'project' | 'global',
  projectRoot: string | null,
  projectId: string | null,
  publication: SyncBasePublication,
): SyncBase {
  const current = base ?? emptySyncBase(scope, projectRoot, projectId);
  return {
    ...current,
    published: publication,
    updatedAt: new Date().toISOString(),
  };
}

/** Advance only the applied section; published stays untouched. */
export function withAppliedBase(
  base: SyncBase | undefined,
  scope: 'project' | 'global',
  projectRoot: string | null,
  projectId: string | null,
  application: SyncBaseApplication,
): SyncBase {
  const current = base ?? emptySyncBase(scope, projectRoot, projectId);
  return {
    ...current,
    applied: application,
    updatedAt: new Date().toISOString(),
  };
}

function syncBaseLockKey(scope: 'project' | 'global', projectId?: string): string {
  if (scope === 'global') return 'global';
  if (!projectId) throw new Error('Project sync base requires a projectId');
  return createHash('sha256').update(projectId.normalize('NFC')).digest('hex');
}

/**
 * Per-scope/device base mutation lock. Every published/applied read-modify-write
 * must hold it (design §3.6.4). Lock order is always: git operation lock →
 * Memory root lock → sync base lock (innermost). No code path may acquire the
 * operation or Memory root lock while holding a base lock, so the ordering is
 * acyclic and a concurrent mutation fails closed instead of losing a section.
 */
function syncBaseLockRoot(
  stateRoot: string,
  scope: 'project' | 'global',
  projectId?: string,
): string {
  return join(syncStateRoot(stateRoot), 'base-locks', syncBaseLockKey(scope, projectId));
}

export function withSyncBaseLock<T>(
  stateRoot: string,
  scope: 'project' | 'global',
  projectId: string | undefined,
  operation: () => T,
): T {
  return withMemoryLock(syncBaseLockRoot(stateRoot, scope, projectId), operation, [], {
    directoryMode: 0o700,
  });
}

/** Locked read-modify-write: the only safe way to advance a base section. */
export function mutateSyncBase(
  stateRoot: string,
  scope: 'project' | 'global',
  projectId: string | undefined,
  mutate: (base: SyncBase | undefined) => SyncBase,
): SyncBase {
  return withSyncBaseLock(stateRoot, scope, projectId, () => {
    const base = readSyncBase(stateRoot, scope, projectId);
    const next = mutate(base);
    writeSyncBase(stateRoot, next);
    return next;
  });
}
