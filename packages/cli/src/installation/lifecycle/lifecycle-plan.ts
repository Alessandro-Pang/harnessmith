import { resolve } from 'node:path';
import { digestPath } from '@kyrbis/shared/filesystem/digest';
import { assertSafePath, entryExists } from '@kyrbis/shared/filesystem/path';
import { KyrbisError } from '../../shared/errors.js';
import type {
  LifecycleChange,
  LifecycleCommand,
  LifecyclePlan,
} from '../../shared/lifecycle-types.js';
import { ignoreRoot, outputRoot } from '../../shared/safe-path.js';
import type { Adapter, InstallRecord, RecordOutput } from '../../shared/types.js';
import {
  outputSpec,
  readInstallRecord,
  readInstallRecordAt,
  sharedPeerOwner,
} from '../records/records.js';

/**
 * Strict path gate for one adapter and, when known, its current record. Managed outputs
 * are regular files: any symlink segment (including a symlink leaf at a destination)
 * fails closed before a lifecycle operation reads or writes anything.
 */
export function assertLifecyclePaths(scope: Adapter, record?: InstallRecord | null): void {
  for (const output of scope.outputs) {
    assertSafePath(outputRoot(scope, output), output.path);
  }
  assertSafePath(scope.home, scope.record);
  for (const ignore of scope.localIgnoreFiles || []) {
    assertSafePath(ignoreRoot(scope, ignore), ignore.path);
  }
  if (!record) return;
  if (record.recordBackup) assertSafePath(scope.home, record.recordBackup);
  for (const output of record.outputs) {
    const root = outputRoot(scope, outputSpec(scope, output.path));
    assertSafePath(root, output.path);
    if (output.backup) assertSafePath(root, output.backup);
  }
}

/** The current installation record of an adapter. */
export function currentRecord(scope: Adapter): InstallRecord {
  const record = readInstallRecord(scope);
  if (!record) {
    throw new KyrbisError(
      'STATE_CONFLICT',
      `No Kyrbis installation found for ${scope.label}: ${scope.record}`,
      5,
    );
  }
  return record;
}

/**
 * Fail-closed preflight shared by restore and uninstall. `--force` only overrides
 * modified managed content; missing backups always block. Restore additionally
 * requires the recorded `recordBackup` to exist because it becomes the active record;
 * uninstall only deletes that file, so its absence is not an integrity problem.
 */
export function assertUnwindable(
  record: InstallRecord,
  force: boolean,
  command: LifecycleCommand,
): void {
  const modified = record.outputs.filter(
    ({ path, checksum }) => entryExists(path) && digestPath(path) !== checksum,
  );
  if (modified.length > 0 && !force) {
    throw new KyrbisError(
      'SAFETY_CONFLICT',
      `Managed files were modified; use --force to ${command} anyway:\n${modified.map(({ path }) => `  ${path}`).join('\n')}`,
      3,
    );
  }
  const missingBackups = record.outputs
    .filter(({ backup }) => backup && !entryExists(backup))
    .map(({ backup }) => backup as string);
  if (command === 'restore' && record.recordBackup && !entryExists(record.recordBackup)) {
    missingBackups.push(record.recordBackup);
  }
  if (missingBackups.length > 0) {
    throw new KyrbisError(
      'INTEGRITY_ERROR',
      `Cannot ${command} because backup files are missing:\n${missingBackups.map((path) => `  ${path}`).join('\n')}`,
      3,
    );
  }
}

/**
 * Read and strictly validate the direct recordBackup before restore changes anything.
 * The existing schema-3 reader rejects damaged, old-schema, or foreign backups; only
 * this one previous layer is ever read, never a chain.
 */
export function previousRecord(scope: Adapter, record: InstallRecord): InstallRecord | null {
  if (!record.recordBackup) return null;
  const previous = readInstallRecordAt(scope, record.recordBackup);
  if (!previous) {
    throw new KyrbisError(
      'INTEGRITY_ERROR',
      `Cannot restore because the record backup is missing: ${record.recordBackup}`,
      3,
    );
  }
  return previous;
}

/** The recordBackup chain walked from the current layer: every file path and its bottom layer. */
export interface RecordChain {
  /** scope.record followed by each recordBackup path walked, including an unreadable tail. */
  paths: string[];
  /** The deepest readable layer: its file path and strictly validated record. */
  bottom: { path: string; record: InstallRecord };
}

/**
 * Walk the recordBackup chain with cycle detection on absolute normalized paths. The snapshot
 * coverage and the strict transfer descent share this one guard, so both reject the same
 * damaged chains: a repeated path is always an INTEGRITY_ERROR, in both modes, before the
 * caller writes anything. `strict` re-reads every layer through previousRecord and fails
 * closed on a missing or damaged backup; the best-effort mode stops at the first unreadable
 * layer because only readable layers can be copied or adopted.
 */
export function readRecordChain(
  scope: Adapter,
  record: InstallRecord,
  strict: boolean,
): RecordChain {
  const paths = [scope.record];
  const visited = new Set<string>([resolve(scope.record)]);
  let bottom = { path: scope.record, record };
  let current = record;
  while (current.recordBackup) {
    const backupPath = current.recordBackup;
    const key = resolve(backupPath);
    if (visited.has(key)) {
      throw new KyrbisError(
        'INTEGRITY_ERROR',
        `Installation record backup chain contains a cycle: ${backupPath}`,
        3,
      );
    }
    visited.add(key);
    paths.push(backupPath);
    let next: InstallRecord | null;
    if (strict) {
      next = previousRecord(scope, current);
    } else {
      try {
        next = readInstallRecordAt(scope, backupPath);
      } catch {
        next = null;
      }
    }
    if (!next) break;
    bottom = { path: backupPath, record: next };
    current = next;
  }
  return { paths, bottom };
}

/**
 * Record files of the current layer and its recordBackup chain, for exact snapshot coverage.
 * A shared-preimage transfer can park a backup on any layer of a peer's chain, so every readable
 * layer must be snapshotted before the unwind. The walk is best-effort: an unreadable deeper layer
 * stops it, because only readable layers can be copied; the transfer itself re-reads the chain
 * strictly and fails closed before writing, so it never mutates a layer that was not snapshotted.
 * A cyclic chain is an INTEGRITY_ERROR here exactly as in the strict transfer descent.
 */
export function recordChainPaths(scope: Adapter, record: InstallRecord): string[] {
  return readRecordChain(scope, record, false).paths;
}

/**
 * A managed output without its own backup survives restore only when the direct previous
 * record still owns the exact current content; modified or missing content is not kept.
 */
export function retainedByPreviousRecord(
  output: RecordOutput,
  previous: InstallRecord | null,
): boolean {
  if (output.backup || !previous) return false;
  const inherited = previous.outputs.find(({ path }) => path === output.path);
  return Boolean(
    inherited && entryExists(output.path) && digestPath(output.path) === inherited.checksum,
  );
}

/** Preview one Adapter's current record using reads and digests only. */
export function describeLifecycle(
  command: LifecycleCommand,
  adapter: Adapter,
  force = false,
  peers: Adapter[] = [],
): LifecyclePlan {
  const record = currentRecord(adapter);
  assertLifecyclePaths(adapter, record);
  assertUnwindable(record, force, command);
  const previous = command === 'restore' ? previousRecord(adapter, record) : null;
  const changes: LifecycleChange[] = record.outputs.map((output) => {
    // A shared canonical target stays while any remaining peer record still owns it.
    if (sharedPeerOwner(outputSpec(adapter, output.path), peers)) {
      return { path: output.path, action: 'keep' };
    }
    if (output.backup) {
      return { path: output.path, action: 'restore-backup', source: output.backup };
    }
    if (retainedByPreviousRecord(output, previous)) return { path: output.path, action: 'keep' };
    return { path: output.path, action: 'remove' };
  });
  const restoresRecord = command === 'restore' && Boolean(record.recordBackup);
  changes.push(
    restoresRecord
      ? { path: adapter.record, action: 'restore-backup', source: record.recordBackup as string }
      : { path: adapter.record, action: 'remove' },
  );
  if (command === 'uninstall' && record.recordBackup) {
    changes.push({ path: record.recordBackup, action: 'remove' });
  }
  if (!restoresRecord) {
    changes.push(
      ...(adapter.localIgnoreFiles || []).map(({ path }) => ({
        path,
        action: 'remove-managed-block' as const,
      })),
    );
  }
  return { command, adapter: adapter.name, force, home: adapter.home, changes };
}
