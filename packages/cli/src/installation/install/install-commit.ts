import { existsSync, lstatSync, mkdirSync, renameSync } from 'node:fs';
import { dirname } from 'node:path';
import { atomicWrite } from '@kyrbis/shared/filesystem/atomic-write';
import { digestPath } from '@kyrbis/shared/filesystem/digest';
import { assertSafePath, entryExists } from '@kyrbis/shared/filesystem/path';
import { KyrbisError } from '../../shared/errors.js';
import { removeExact, replaceManagedBlock, timestamp } from '../../shared/files.js';
import { packageVersion } from '../../shared/package-metadata.js';
import {
  assertSafeOutputPath,
  assertSafeScopePaths,
  ignoreRoot,
  pruneEmptyDirectories,
} from '../../shared/safe-path.js';
import { restoreSnapshots } from '../../shared/snapshots.js';
import type { InstallRecord, PreparedInstall } from '../../shared/types.js';
import { managedBlockMarker } from '../records/records.js';

function assertCommitPaths(prepared: PreparedInstall, stamp: string): void {
  const { scope } = prepared;
  assertSafeScopePaths(scope);
  assertSafePath(scope.home, prepared.stageRoot);
  for (const output of prepared.outputs) {
    assertSafePath(prepared.stageRoot, output.staged);
    assertSafeOutputPath(scope, output, output.destination);
    assertSafeOutputPath(scope, output, `${output.destination}.backup-${stamp}`);
  }
  for (const ignore of scope.localIgnoreFiles || []) {
    assertSafePath(ignoreRoot(scope, ignore), ignore.path);
  }
  assertSafePath(scope.home, scope.record);
  assertSafePath(scope.home, `${scope.record}.backup-${stamp}`);
}

/**
 * Move staged outputs into place and write this layer's record. Replaced content is kept
 * as a sibling `.backup-<stamp>` rename so `rollbackInstall` can restore it until the
 * overall install succeeds. Every output is a regular file, so a single rename transaction
 * covers both the backup and the publish. `committedOutputs` deduplicates shared canonical
 * instruction targets already written by an earlier adapter in the same batch: the file is
 * written once, while every peer record still owns it with the same checksum.
 */
export function commitInstall(
  prepared: PreparedInstall,
  stamp = timestamp(),
  committedOutputs?: Map<string, string>,
): PreparedInstall {
  const { scope } = prepared;
  assertCommitPaths(prepared, stamp);
  for (const output of prepared.outputs) {
    mkdirSync(dirname(output.destination), { recursive: true });
    assertSafeOutputPath(scope, output, output.destination);
    if (entryExists(output.destination)) {
      // Only a regular file can be backed up and later restored: lifecycle
      // snapshots reject every other entry, so replacing a directory or symlink
      // would publish an installation the CLI can no longer unwind.
      if (!lstatSync(output.destination).isFile()) {
        throw new KyrbisError(
          'SAFETY_CONFLICT',
          `Refusing to replace a non-regular managed target: ${output.destination}`,
          3,
        );
      }
      const stagedDigest = digestPath(output.staged);
      const sharedCommitted = output.peers?.length
        ? committedOutputs?.get(output.destination)
        : undefined;
      const unchanged =
        stagedDigest !== null &&
        stagedDigest === digestPath(output.destination) &&
        (output.managed || sharedCommitted === stagedDigest);
      if (unchanged) {
        committedOutputs?.set(output.destination, stagedDigest);
        continue;
      }
      const backup = `${output.destination}.backup-${stamp}`;
      renameSync(output.destination, backup);
      prepared.backups.push({ original: output.destination, backup });
    }
    renameSync(output.staged, output.destination);
    prepared.installed.push(output.destination);
    committedOutputs?.set(output.destination, digestPath(output.destination) ?? '');
  }
  for (const ignore of scope.localIgnoreFiles || []) {
    assertSafePath(ignoreRoot(scope, ignore), ignore.path);
    replaceManagedBlock(ignore.path, managedBlockMarker, ignore.lines, ignore);
    prepared.ignoreWritten += 1;
  }
  mkdirSync(dirname(scope.record), { recursive: true });
  assertSafePath(scope.home, scope.record);
  if (existsSync(scope.record)) {
    prepared.recordBackup = `${scope.record}.backup-${stamp}`;
    renameSync(scope.record, prepared.recordBackup);
  }
  const record: InstallRecord = {
    schemaVersion: 4,
    adapter: scope.name,
    packageVersion,
    installedAt: new Date().toISOString(),
    outputs: prepared.outputs.map(({ destination }) => ({
      path: destination,
      checksum: digestPath(destination) ?? '',
      backup: prepared.backups.find(({ original }) => original === destination)?.backup || null,
    })),
    ignoreFiles: (scope.localIgnoreFiles || []).map(({ path }) => path),
    recordBackup: prepared.recordBackup,
  };
  atomicWrite(scope.record, `${JSON.stringify(record, null, 2)}\n`);
  prepared.recordWritten = true;
  return prepared;
}

export function rollbackInstall(prepared: PreparedInstall): void {
  const { scope } = prepared;
  if (prepared.recordWritten) {
    assertSafePath(scope.home, scope.record);
    removeExact(scope.record);
  }
  if (prepared.recordBackup && existsSync(prepared.recordBackup)) {
    assertSafePath(scope.home, prepared.recordBackup);
    assertSafePath(scope.home, scope.record);
    renameSync(prepared.recordBackup, scope.record);
  }
  for (const path of [...prepared.installed].reverse()) {
    const output = prepared.outputs.find(({ destination }) => destination === path);
    if (output) assertSafePath(output.root, path);
    removeExact(path);
  }
  for (const { original, backup } of [...prepared.backups].reverse()) {
    const output = prepared.outputs.find(({ destination }) => destination === original);
    if (!output) continue;
    assertSafePath(output.root, original);
    assertSafePath(output.root, backup);
    if (entryExists(backup)) renameSync(backup, original);
  }
  for (let index = 0; index < prepared.ignoreWritten; index += 1) {
    const ignore = scope.localIgnoreFiles?.[index];
    const snapshot = prepared.ignoreSnapshots[index];
    if (!ignore || !snapshot) continue;
    assertSafePath(ignoreRoot(scope, ignore), snapshot.path);
    restoreSnapshots([snapshot]);
  }
  assertSafePath(scope.home, prepared.stageRoot);
  removeExact(prepared.stageRoot);
  if (!prepared.recordBackup) {
    pruneEmptyDirectories([
      ...prepared.outputs
        .filter(
          ({ destination }) => !prepared.backups.some(({ original }) => original === destination),
        )
        .map(({ destination, root }) => ({ path: dirname(destination), root })),
      { path: dirname(scope.record), root: scope.home },
    ]);
  }
}
