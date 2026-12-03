import { readFileSync } from 'node:fs';
import { atomicWrite } from '@kyrbis/shared/filesystem/atomic-write';
import { assertSafePath, entryExists, isSymlink } from '@kyrbis/shared/filesystem/path';
import { lifecycleTransaction } from '../installation/lifecycle/lifecycle-transaction.js';
import { KyrbisError } from '../shared/errors.js';
import {
  type HooksDocument,
  hasManagedGroups,
  readHooksDocument,
  sha256,
} from './codex-hook-document.js';
import type { CodexHookOptions, CodexHookPlan } from './codex-hook-plan.js';
import {
  type CodexHookPaths,
  type CodexHookRecord,
  mutableHookPaths,
  readHookRecord,
} from './codex-hook-record.js';

/**
 * Locked-state verification for the hook lifecycle: plans are computed before
 * the scope lock, so every write must re-validate the fresh record/target/
 * backup. Managed bytes alone never prove an installation; a missing record
 * (crash between the target and record writes) gets a controlled repair.
 */

export function verifyInstallRecord(
  paths: CodexHookPaths,
  plan: CodexHookPlan,
  hookCommand: string,
  options: CodexHookOptions,
  rendered: string,
  dryRun: boolean,
): void {
  const record = readHookRecord(paths);
  const contentDigest = sha256(rendered);
  if (record) {
    if (
      record.target !== paths.target ||
      record.backup.path !== paths.backup ||
      record.hookCommand !== hookCommand ||
      record.contentDigest !== contentDigest
    ) {
      throw new KyrbisError(
        'STATE_CONFLICT',
        'Codex hook record does not match the managed target; refusing to claim unchanged',
        3,
        { reason: 'hooks-record-conflict' },
      );
    }
    if (record.backup.existed && !entryExists(record.backup.path)) {
      throw new KyrbisError(
        'STATE_CONFLICT',
        `Codex hook record references a missing backup: ${record.backup.path}`,
        3,
        { reason: 'hooks-backup-missing' },
      );
    }
    if (!record.backup.existed && entryExists(paths.backup)) {
      throw new KyrbisError(
        'STATE_CONFLICT',
        `Codex hook backup exists but the record says no prior file: ${paths.backup}`,
        3,
        { reason: 'hooks-backup-conflict' },
      );
    }
    plan.action = 'unchanged';
    plan.reasonCode = 'hooks-already-managed';
    return;
  }
  // Crash-between recovery: backup presence is the durable evidence of whether
  // a pre-install file existed (it is written before the target).
  if (entryExists(paths.backup) && isSymlink(paths.backup)) {
    throw new KyrbisError(
      'SAFETY_CONFLICT',
      `Codex hook backup is a symbolic link: ${paths.backup}`,
      3,
    );
  }
  const existed = entryExists(paths.backup);
  plan.action = 'install';
  if (dryRun) {
    plan.reasonCode = 'hooks-record-recovery-ready';
    return;
  }
  lifecycleTransaction(mutableHookPaths(paths), () => {
    const repaired: CodexHookRecord = {
      schemaVersion: 1,
      kind: 'codex-hooks',
      installedAt: new Date().toISOString(),
      target: paths.target,
      backup: { path: paths.backup, existed },
      hookCommand,
      contentDigest,
      runtimeEntry: options.runtimeEntry,
      node: options.nodePath ?? process.execPath,
    };
    atomicWrite(paths.record, `${JSON.stringify(repaired, null, 2)}\n`, 0o600);
  });
  plan.reasonCode = 'hooks-record-recovered';
}

/**
 * Orphan install state (no record) with managed bytes or a backup file: the
 * pre-install snapshot is unproven, so a normal install must never overwrite or
 * delete the backup. Managed bytes conflict regardless of the requested
 * command; a backup byte-identical to the still-unmanaged target proves a crash
 * before the target write and is completed without touching the backup.
 * Returns true when the orphan state was handled (recovery or conflict).
 */
export function resolveOrphanInstallState(
  paths: CodexHookPaths,
  plan: CodexHookPlan,
  hookCommand: string,
  options: CodexHookOptions,
  fresh: { content: string | null; document: HooksDocument },
  freshRendered: string,
  dryRun: boolean,
): boolean {
  if (readHookRecord(paths)) return false;
  const managed = hasManagedGroups(fresh.document);
  const backupExists = entryExists(paths.backup);
  if (!managed && !backupExists) return false;
  if (managed) {
    throw new KyrbisError(
      'STATE_CONFLICT',
      'Codex hooks target contains managed groups without an installation record; the pre-install state cannot be proven. Re-run install with the originally installed command to recover the record.',
      3,
      { reason: 'hooks-crash-state-conflict' },
    );
  }
  assertSafePath(paths.home, paths.backup);
  if (isSymlink(paths.backup)) {
    throw new KyrbisError(
      'SAFETY_CONFLICT',
      `Codex hook backup is a symbolic link: ${paths.backup}`,
      3,
    );
  }
  const backupContent = readFileSync(paths.backup, 'utf8');
  if (fresh.content === null || backupContent !== fresh.content) {
    throw new KyrbisError(
      'STATE_CONFLICT',
      `Codex hook backup exists without an installation record and does not match the target; refusing to overwrite or delete it before the pre-install state is proven: ${paths.backup}`,
      3,
      { reason: 'hooks-backup-conflict' },
    );
  }
  plan.action = 'install';
  if (dryRun) {
    plan.reasonCode = 'hooks-crash-recovery-ready';
    return true;
  }
  lifecycleTransaction(mutableHookPaths(paths), () => {
    const recovered: CodexHookRecord = {
      schemaVersion: 1,
      kind: 'codex-hooks',
      installedAt: new Date().toISOString(),
      target: paths.target,
      backup: { path: paths.backup, existed: true },
      hookCommand,
      contentDigest: sha256(freshRendered),
      runtimeEntry: options.runtimeEntry,
      node: options.nodePath ?? process.execPath,
    };
    atomicWrite(paths.target, freshRendered, 0o644);
    atomicWrite(paths.record, `${JSON.stringify(recovered, null, 2)}\n`, 0o600);
  });
  plan.reasonCode = 'hooks-crash-recovered';
  return true;
}

/** Re-read record/target/backup under the lock; restore never writes stale bytes. */
export function freshRestoreBackup(
  paths: CodexHookPaths,
  plan: CodexHookPlan,
  record: CodexHookRecord,
  backupContent: string | null,
  force: boolean,
): string | null {
  const freshRecord = readHookRecord(paths);
  if (!freshRecord || JSON.stringify(freshRecord) !== JSON.stringify(record)) {
    throw new KyrbisError(
      'STATE_CONFLICT',
      'Codex hook record changed after the restore plan; re-run restore',
      3,
      { reason: 'hooks-record-changed' },
    );
  }
  const freshTarget = readHooksDocument(paths.target).content;
  const freshDigest = freshTarget === null ? null : sha256(freshTarget);
  if (freshDigest !== plan.beforeDigest && !force) {
    throw new KyrbisError(
      'SAFETY_CONFLICT',
      'Codex hooks file changed after install; restore requires --force to overwrite the modification',
      3,
      { reason: 'hooks-modified' },
    );
  }
  if (freshRecord.backup.existed) {
    assertSafePath(paths.home, freshRecord.backup.path);
    if (isSymlink(freshRecord.backup.path)) {
      throw new KyrbisError(
        'SAFETY_CONFLICT',
        `Codex hook backup is a symbolic link: ${freshRecord.backup.path}`,
        3,
      );
    }
  }
  const freshBackup = freshRecord.backup.existed
    ? readFileSync(freshRecord.backup.path, 'utf8')
    : null;
  if (freshBackup !== backupContent) {
    throw new KyrbisError(
      'STATE_CONFLICT',
      'Codex hook backup changed after the restore plan; refusing to restore stale bytes',
      3,
      { reason: 'hooks-backup-changed' },
    );
  }
  return freshBackup;
}

/** Uninstall conflicts when the record changed after the plan. */
export function assertUninstallRecordUnchanged(
  paths: CodexHookPaths,
  record: CodexHookRecord | null,
): CodexHookRecord | null {
  const freshRecord = readHookRecord(paths);
  if (JSON.stringify(freshRecord ?? null) !== JSON.stringify(record ?? null)) {
    throw new KyrbisError(
      'STATE_CONFLICT',
      'Codex hook record changed after the uninstall plan; re-run uninstall',
      3,
      { reason: 'hooks-record-changed' },
    );
  }
  return freshRecord;
}
