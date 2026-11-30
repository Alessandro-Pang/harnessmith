import { KyrbisError } from '../../shared/errors.js';
import type { LifecycleCommand } from '../../shared/lifecycle-types.js';
import type { Adapter, InstallOptions, InstallRecord } from '../../shared/types.js';
import { type ScopeLockContext, withScopeLocks } from '../operation-lock.js';
import { assertNonOverlappingAdapters, readInstallRecord } from '../records/records.js';
import {
  assertLifecyclePaths,
  assertUnwindable,
  currentRecord,
  previousRecord,
  recordChainPaths,
} from './lifecycle-plan.js';
import { pruneEmptyHome, restoreOnce, uninstallOnce } from './lifecycle-restore.js';
import { lifecycleTransaction, mutableLifecyclePaths } from './lifecycle-transaction.js';

/**
 * Peers that still hold an installed record may receive a transferred shared preimage during the
 * unwind, so their operation locks and record snapshots must join the transaction. Only installed
 * peers are locked; an absent peer has no record to adopt a backup.
 */
function installedPeers(peers: Adapter[]): Adapter[] {
  return peers.filter((peer) => readInstallRecord(peer) !== null);
}

function peerRecordPaths(peers: Adapter[]): { root: string; path: string }[] {
  // A transfer can park a preimage on any layer of a peer's recordBackup chain, so snapshot
  // the whole readable chain, not just the peer's current record.
  return installedPeers(peers).flatMap((peer) => {
    const record = readInstallRecord(peer);
    if (!record) return [];
    return recordChainPaths(peer, record).map((path) => ({ root: peer.home, path }));
  });
}

/**
 * Shared-target ownership spans the whole batch: every other batch adapter counts as a peer
 * while its record still owns the target, so a shared canonical file is kept (and its backup
 * transferred) until the last remaining owner restores or removes it. Records are read live
 * during the unwind, so an adapter processed earlier stops counting once its record is removed,
 * while a reactivated previous layer keeps counting after a restore. External peers keep their
 * existing semantics and are consulted first.
 */
function ownershipPeers(batch: Adapter[], adapter: Adapter, peers: Adapter[]): Adapter[] {
  return [...peers, ...batch.filter((other) => other.name !== adapter.name)];
}

/**
 * An earlier batch member may have transferred a shared preimage backup into this adapter's
 * record. Re-read it under the held locks so the unwind sees the adopted backup; the preflight
 * record stays the validation baseline and its snapshot paths already cover the backup file.
 * A vanished record means the batch is inconsistent: fail closed before any further mutation.
 */
function batchRecord(adapter: Adapter): InstallRecord {
  const record = readInstallRecord(adapter);
  if (!record) {
    throw new KyrbisError(
      'STATE_CONFLICT',
      `Installation record disappeared during the batch lifecycle: ${adapter.record}`,
      5,
    );
  }
  return record;
}

/** Preflight every adapter before any mutation so a rejection never strands a partial unwind. */
function preflight(adapters: Adapter[], force: boolean, command: LifecycleCommand) {
  return adapters.map((adapter) => {
    const record = currentRecord(adapter);
    assertLifecyclePaths(adapter, record);
    assertUnwindable(record, force, command);
    // Restore reactivates the direct recordBackup: validate it before any adapter mutates.
    if (command === 'restore') previousRecord(adapter, record);
    return { adapter, record };
  });
}

/**
 * Restore the single current layer of every adapter: outputs revert to their backups
 * (identical managed content owned by the direct previous record is kept), and each
 * record reverts to its validated recordBackup (or is removed). User data is never touched.
 * Shared canonical targets are owned across the whole batch: only the last remaining owner
 * restores or removes them, and a bottom-layer preimage is handed to the surviving owner.
 */
export function restoreAll(
  adapters: Adapter[],
  options: Pick<InstallOptions, 'force' | 'peers'> = {},
) {
  assertNonOverlappingAdapters(adapters);
  const force = options.force || false;
  const batchNames = new Set(adapters.map(({ name }) => name));
  const peers = (options.peers ?? []).filter(({ name }) => !batchNames.has(name));
  const lockScopes = [...adapters, ...installedPeers(peers)];
  return withScopeLocks(lockScopes, () => {
    const current = preflight(adapters, force, 'restore');
    return lifecycleTransaction(
      [
        ...current.flatMap(({ adapter, record }) => mutableLifecyclePaths(adapter, record)),
        ...peerRecordPaths(peers),
      ],
      () =>
        current.map(({ adapter }) => ({
          adapter: adapter.name,
          restored: restoreOnce(
            adapter,
            batchRecord(adapter),
            ownershipPeers(adapters, adapter, peers),
          ),
        })),
    );
  });
}

/**
 * Uninstall the single current installation of every adapter: original user files are
 * restored from backups, managed content without a backup is removed, and the record
 * plus its recordBackup file are deleted. No older layer is read or unwound.
 * Shared canonical targets are owned across the whole batch: only the last remaining owner
 * restores or removes them, and a bottom-layer preimage is handed to the surviving owner.
 */
export function uninstallAll(
  adapters: Adapter[],
  options: Pick<InstallOptions, 'force' | 'peers'> = {},
  withLocks?: ScopeLockContext,
) {
  assertNonOverlappingAdapters(adapters);
  const force = options.force || false;
  const batchNames = new Set(adapters.map(({ name }) => name));
  const peers = (options.peers ?? []).filter(({ name }) => !batchNames.has(name));
  const lockScopes = [...adapters, ...installedPeers(peers)];
  const runLocked = withLocks ?? ((operation) => withScopeLocks(lockScopes, operation));
  const results = runLocked(() => {
    const current = preflight(adapters, force, 'uninstall');
    return lifecycleTransaction(
      [
        ...current.flatMap(({ adapter, record }) => mutableLifecyclePaths(adapter, record)),
        ...peerRecordPaths(peers),
      ],
      () =>
        current.map(({ adapter }) => ({
          adapter: adapter.name,
          uninstalled: uninstallOnce(
            adapter,
            batchRecord(adapter),
            ownershipPeers(adapters, adapter, peers),
          ),
        })),
    );
  });
  // After lock release: drop homes left empty so skills-cli agent detection sees no ghosts.
  for (const adapter of adapters) pruneEmptyHome(adapter);
  return results;
}
