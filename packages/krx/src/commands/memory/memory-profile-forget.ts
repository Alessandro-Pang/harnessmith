import { planForget } from '../../lib/backup/forget/forget-plan.js';
import { buildTombstones } from '../../lib/backup/forget/forget-tombstones.js';
import { controlIdFor, readDeletionControl } from '../../lib/backup/sync/sync-controls.js';
import {
  maximumUserProfileKeyLength,
  userProfileKeyPattern,
} from '../../lib/filesystem/user-profile-record.js';
import type {
  MemoryWriteCandidate,
  MemoryWriteResult,
} from '../../lib/memory/core/memory-write.js';
import { output } from '../../lib/memory/core/memory-write.js';
import { forgetProfileEntry, readProfileEntry } from '../../lib/memory/profile/profile-store.js';
import { storageDbPath } from '../../lib/memory/storage/storage-db.js';
import { withStorageTransaction } from '../../lib/memory/storage/storage-transaction.js';
import { assertNoHighConfidenceSecret } from '../../lib/security/secret-hygiene.js';
import { assertRuntimeCanMutate } from '../../runtime.js';
import type { Io, Runtime } from '../../types.js';

export interface RemoveProfileOptions {
  key: string;
  json?: boolean;
}

function profileResult(action: MemoryWriteCandidate['action'], path: string): MemoryWriteCandidate {
  return { version: 1, action, kind: 'profile', path, reference: 'memory:profile' };
}

/**
 * Forget one canonical profile entry with the same authorized non-body
 * tombstone as `backup forget apply`: the plan names the target, and the
 * deletion plus tombstone commit in one SQLite transaction, so an old global
 * bundle can never resurrect the key through sync or restore.
 */
export function removeProfileEntry(
  runtime: Runtime,
  options: RemoveProfileOptions,
  io: Io = console,
): MemoryWriteResult {
  assertRuntimeCanMutate(runtime);
  assertNoHighConfidenceSecret([options.key], 'User profile forget request');
  if (
    !userProfileKeyPattern.test(options.key) ||
    options.key.length > maximumUserProfileKeyLength
  ) {
    throw new Error(
      'Profile key must be 1-100 characters using lowercase ASCII letters, digits, dots, or hyphens',
    );
  }
  const result = withStorageTransaction(runtime, 'global', ({ root, db, now }) => {
    const entry = readProfileEntry(db, options.key);
    if (!entry) return profileResult('unchanged', storageDbPath(root));
    const plan = planForget(runtime, undefined, { profileKeys: [options.key] });
    if (plan.conflicts.length > 0) {
      throw new Error(
        `Profile forget has conflicts: ${plan.conflicts
          .map((conflict) => `${conflict.path} (${conflict.reasonCode})`)
          .join(', ')}`,
      );
    }
    const { profileControls, controlDigest } = buildTombstones(db, plan, now);
    const tombstone = profileControls.find((control) => control.key === options.key);
    if (!tombstone || tombstone.contentDigest !== entry.content_digest) {
      throw new Error(`Profile forget tombstone was not authorized: ${options.key}`);
    }
    const removed = forgetProfileEntry(db, options.key, now, {
      controlId: controlIdFor({
        namespace: 'global',
        memoryId: options.key,
        contentDigest: entry.content_digest,
      }),
      proposalId: plan.proposalId,
      controlDigest,
      contentDigest: entry.content_digest,
      parentContentDigest: entry.parent_content_digest ?? null,
      deletedAt: now,
    });
    if (!removed) {
      throw new Error(`Profile forget postcondition failed: ${options.key}`);
    }
    const persisted = db
      .prepare('SELECT COUNT(*) AS total FROM profile_entries WHERE key = ?')
      .get(options.key) as { total: number };
    if (persisted.total !== 0) {
      throw new Error(`Profile forget postcondition failed: ${options.key}`);
    }
    const control = readDeletionControl(db, 'global', options.key);
    if (!control || control.content_digest !== entry.content_digest) {
      throw new Error(`Profile forget tombstone postcondition failed: ${options.key}`);
    }
    return profileResult('updated', storageDbPath(root));
  });
  return output(result, Boolean(options.json), io);
}
