import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { atomicWrite } from '@kyrbis/shared/filesystem/atomic-write';
import { assertSafePath } from '@kyrbis/shared/filesystem/path';
import { readBoundedRegularFile } from '../../filesystem/bounded-file.js';
import { withExclusiveDirectoryLock } from '../../filesystem/locking/exclusive-lock.js';
import { canonicalJsonFile } from '../storage/canonical-json.js';
import {
  assertMemoryId,
  assertMemoryNamespace,
  type MemoryNamespace,
  namespaceId,
} from '../storage/memory-identity.js';
import { StorageFailureError } from '../storage/storage-errors.js';
import { assertVerificationRecord, type SourceVerificationRecord } from './verification-record.js';

/**
 * Device-local verification evidence store (WP4 T04-03). Records live under the
 * runtime state root, never inside the managed Memory root, so they cannot
 * enter portable exports, backups or Git sync, and search-index rebuilds never
 * touch them. Workspace rebinding is detected by exact identity comparison,
 * not by deleting history.
 */
const maximumVerificationRecordBytes = 256 * 1024;

function verificationStoreRoot(stateRoot: string): string {
  return join(stateRoot, 'memory-verification');
}

export function verificationRecordPath(
  stateRoot: string,
  namespace: MemoryNamespace,
  memoryId: string,
): string {
  assertMemoryNamespace(namespace);
  assertMemoryId(memoryId);
  const path = join(verificationStoreRoot(stateRoot), namespaceId(namespace), `${memoryId}.json`);
  assertSafePath(verificationStoreRoot(stateRoot), path);
  return path;
}

/** Read one record; absent means unverified. Invalid records fail closed. */
export function readVerificationRecord(
  stateRoot: string,
  namespace: MemoryNamespace,
  memoryId: string,
): SourceVerificationRecord | null {
  const path = verificationRecordPath(stateRoot, namespace, memoryId);
  if (!existsSync(path)) return null;
  let content: string;
  try {
    content = readBoundedRegularFile(path, {
      maxBytes: maximumVerificationRecordBytes,
      subject: 'Source verification record',
    }).content;
  } catch {
    throw new StorageFailureError(
      'storage-inconsistent',
      `Source verification record is unreadable: ${path}`,
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    throw new StorageFailureError(
      'storage-inconsistent',
      `Source verification record is corrupt: ${path}`,
    );
  }
  assertVerificationRecord(parsed);
  if (parsed.memoryId !== memoryId) {
    throw new StorageFailureError(
      'storage-inconsistent',
      `Source verification record identity mismatch: ${path}`,
    );
  }
  return parsed;
}

/**
 * Persist one record under the device store lock. The namespace is supplied by
 * the caller because the schema 1 record identity is memoryId + binding, and
 * `global` vs `global:shared` cannot be derived from the record alone.
 */
export function writeVerificationRecord(
  stateRoot: string,
  namespace: MemoryNamespace,
  record: SourceVerificationRecord,
): void {
  assertVerificationRecord(record);
  const path = verificationRecordPath(stateRoot, namespace, record.memoryId);
  withExclusiveDirectoryLock(
    verificationStoreRoot(stateRoot),
    'Source verification store',
    () => {
      atomicWrite(path, canonicalJsonFile(record), 0o600);
    },
    { directoryMode: 0o700 },
  );
}

export interface VerificationInvalidation {
  invalidated: number;
  alreadyUnverified: number;
  absent: number;
}

/**
 * Unverified-invalidation API for the later Backup/sync apply step (design
 * §3.6.3): every received record becomes device-local unverified. Idempotent;
 * absent records are already unverified and are never created here. This module
 * does not modify sync itself.
 */
export function markVerificationUnverified(
  stateRoot: string,
  namespace: MemoryNamespace,
  memoryIds: readonly string[],
  reasonCode = 'sync-applied',
): VerificationInvalidation {
  const result: VerificationInvalidation = { invalidated: 0, alreadyUnverified: 0, absent: 0 };
  for (const memoryId of [...new Set(memoryIds)].sort()) {
    const record = readVerificationRecord(stateRoot, namespace, memoryId);
    if (!record) {
      result.absent += 1;
      continue;
    }
    if (record.state === 'unverified' && record.reasonCode === reasonCode) {
      result.alreadyUnverified += 1;
      continue;
    }
    writeVerificationRecord(stateRoot, namespace, {
      ...record,
      state: 'unverified',
      verifiedAt: null,
      reasonCode,
    });
    result.invalidated += 1;
  }
  return result;
}
