import { mkdirSync, readdirSync, renameSync, rmdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { atomicWrite } from '@kyrbis/shared/filesystem/atomic-write';
import { assertSafePath, entryExists, isSymlink } from '@kyrbis/shared/filesystem/path';
import { removeExact, replaceManagedBlock } from '../../shared/files.js';
import type { LifecycleCommand } from '../../shared/lifecycle-types.js';
import { ignoreRoot, outputRoot, pruneEmptyDirectories } from '../../shared/safe-path.js';
import type { Adapter, InstallRecord } from '../../shared/types.js';
import { validateRecord } from '../records/record-validation.js';
import {
  managedBlockMarker,
  outputSpec,
  readInstallRecord,
  sharedPeerOwner,
} from '../records/records.js';
import {
  assertLifecyclePaths,
  previousRecord,
  readRecordChain,
  retainedByPreviousRecord,
} from './lifecycle-plan.js';

function rootFor(scope: Adapter, path: string): string {
  return outputRoot(scope, outputSpec(scope, path));
}

/**
 * Hand the shared user preimage to a remaining peer record so the backup never depends on which
 * peer leaves first. The first installer owns the only backup of a shared canonical target;
 * when it leaves while a peer still owns the file, the peer adopts the backup reference and the
 * final peer restores it. The peer may be an external adapter or a member of the same batch
 * processed later; the caller holds the peer's operation lock and snapshots its record chain in
 * the lifecycle transaction, so the transfer is atomic with the rest of the unwind.
 *
 * The reference must land on the layer that actually unwinds the target last. Restore reactivates
 * the direct recordBackup and replaces the current record, so parking the preimage on the current
 * record would discard it; instead it is parked on the bottom of the peer's recordBackup chain,
 * which a later restore reactivates and finally returns. A current layer that already holds its own
 * intermediate backup keeps it (restored in place) while the deeper preimage is parked below, so
 * the true user preimage is never orphaned. Uninstall deletes the chain and restores only the
 * current outputs, so it adopts into the current record. The chain is re-read strictly and fails
 * closed before any write; a peer whose bottom layer already owns a backup keeps it untouched.
 */
function transferSharedBackup(
  path: string,
  backup: string,
  peer: Adapter,
  command: LifecycleCommand,
): void {
  const peerRecord = readInstallRecord(peer);
  if (!peerRecord) return;
  let target = peerRecord;
  let targetPath = peer.record;
  if (command === 'restore') {
    // The same cycle-guarded descent the snapshot walk uses, in strict mode: a cyclic or
    // damaged chain fails closed before any write, and the preimage parks on the bottom layer.
    const chain = readRecordChain(peer, peerRecord, true);
    target = chain.bottom.record;
    targetPath = chain.bottom.path;
  }
  const targetOutput = target.outputs.find((item) => item.path === path);
  if (!targetOutput || targetOutput.backup) return;
  const updated: InstallRecord = {
    ...target,
    outputs: target.outputs.map((item) => (item.path === path ? { ...item, backup } : item)),
  };
  validateRecord(peer, updated);
  assertSafePath(peer.home, targetPath);
  atomicWrite(targetPath, `${JSON.stringify(updated, null, 2)}\n`);
}

/**
 * Revert the current layer's outputs: content with a backup gets the original user file
 * back; content without a backup is removed only because the current record owns it,
 * unless the direct previous record still owns the exact same content (identical repeated
 * installs keep no output backup). Shared canonical targets survive while any remaining
 * peer record still owns them; peers include same-batch adapters, and ownership is read from
 * live records so only the last remaining owner in the batch restores or removes the file.
 * Path checks run again immediately before each mutation.
 *
 * A shared preimage is handed to a remaining peer only for the bottom layer — when no
 * previous record still owns the target. While the previous record owns it, this layer's
 * backup is an intermediate preimage, so it is restored in place and the deeper backup
 * chain stays with the reactivated previous record; transferring it to the peer would
 * orphan the true user preimage and leave the wrong content behind.
 */
function unwindOutputs(
  scope: Adapter,
  record: InstallRecord,
  previous: InstallRecord | null,
  peers: Adapter[],
  command: LifecycleCommand,
): void {
  for (const output of [...record.outputs].reverse()) {
    const peerOwner = sharedPeerOwner(outputSpec(scope, output.path), peers);
    const previousOwns = previous?.outputs.some((item) => item.path === output.path) ?? false;
    if (peerOwner && !previousOwns) {
      if (output.backup)
        transferSharedBackup(output.path, output.backup, peerOwner.adapter, command);
      continue;
    }
    const root = rootFor(scope, output.path);
    assertSafePath(root, output.path);
    if (!retainedByPreviousRecord(output, previous) && entryExists(output.path)) {
      removeExact(output.path);
    }
    if (output.backup) {
      assertSafePath(root, output.backup);
      mkdirSync(dirname(output.path), { recursive: true });
      renameSync(output.backup, output.path);
    }
  }
}

function removeIgnoreBlocks(scope: Adapter): void {
  for (const ignore of scope.localIgnoreFiles || []) {
    assertSafePath(ignoreRoot(scope, ignore), ignore.path);
    replaceManagedBlock(ignore.path, managedBlockMarker, [], ignore);
  }
}

/** Drop directories Kyrbis created for its own outputs once nothing else lives in them. */
function pruneEmptyParents(scope: Adapter, record: InstallRecord): void {
  pruneEmptyDirectories([
    ...record.outputs
      .filter(({ backup }) => !backup)
      .map(({ path }) => ({ path: dirname(path), root: rootFor(scope, path) })),
    { path: dirname(scope.record), root: scope.home },
  ]);
}

/**
 * Remove the adapter home itself when uninstall left it empty. skills-cli detects installed
 * agents by probing these directories; a ghost empty home would keep shared skill targets
 * (e.g. ~/.agents/skills) alive after the last real peer uninstalled. Non-empty homes —
 * including any user content — are always preserved. Must run after the operation lock is
 * released, because the lock itself lives inside the home while the transaction runs.
 */
export function pruneEmptyHome(scope: Adapter): void {
  if (!entryExists(scope.home) || isSymlink(scope.home)) return;
  if (readdirSync(scope.home).length > 0) return;
  rmdirSync(scope.home);
}

/**
 * Basic single-layer restore mutation: the direct recordBackup is read and strictly
 * validated before any output changes, outputs revert to their backups (or survive when
 * the previous record still owns identical content), then the recordBackup becomes the
 * active record; otherwise the record is removed and the managed ignore blocks are
 * dropped. Rollback is owned by lifecycleTransaction, so this function keeps no staging
 * or journal of its own.
 */
export function restoreOnce(
  scope: Adapter,
  record: InstallRecord,
  peers: Adapter[] = [],
): InstallRecord {
  assertLifecyclePaths(scope, record);
  const previous = previousRecord(scope, record);
  unwindOutputs(scope, record, previous, peers, 'restore');
  assertSafePath(scope.home, scope.record);
  removeExact(scope.record);
  if (record.recordBackup) {
    assertSafePath(scope.home, record.recordBackup);
    renameSync(record.recordBackup, scope.record);
  } else {
    removeIgnoreBlocks(scope);
    pruneEmptyParents(scope, record);
  }
  return record;
}

/**
 * Basic single-layer uninstall mutation: outputs revert to their backups, then the
 * record and its recordBackup file are removed without ever reading the older record.
 * No chain is unwound; user data is never touched.
 */
export function uninstallOnce(
  scope: Adapter,
  record: InstallRecord,
  peers: Adapter[] = [],
): InstallRecord {
  assertLifecyclePaths(scope, record);
  unwindOutputs(scope, record, null, peers, 'uninstall');
  assertSafePath(scope.home, scope.record);
  removeExact(scope.record);
  if (record.recordBackup) {
    assertSafePath(scope.home, record.recordBackup);
    removeExact(record.recordBackup);
  }
  removeIgnoreBlocks(scope);
  pruneEmptyParents(scope, record);
  return record;
}
