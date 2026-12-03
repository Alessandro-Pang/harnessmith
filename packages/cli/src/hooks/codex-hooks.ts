import { readFileSync } from 'node:fs';
import { atomicWrite } from '@kyrbis/shared/filesystem/atomic-write';
import { assertSafePath, isSymlink } from '@kyrbis/shared/filesystem/path';
import { lifecycleTransaction } from '../installation/lifecycle/lifecycle-transaction.js';
import { withScopeLocks } from '../installation/operation-lock.js';
import { KyrbisError } from '../shared/errors.js';
import { removeExact } from '../shared/files.js';
import type { Adapter } from '../shared/types.js';
import {
  codexHookCommand,
  countPreservedHandlers,
  readHooksDocument,
  renderDocument,
  sha256,
  withManagedGroups,
  withoutManagedGroups,
} from './codex-hook-document.js';
import { basePlan, type CodexHookOptions, type CodexHookPlan } from './codex-hook-plan.js';
import {
  assertHookPaths,
  type CodexHookRecord,
  codexHookPaths,
  mutableHookPaths,
  readHookRecord,
} from './codex-hook-record.js';
import {
  assertUninstallRecordUnchanged,
  freshRestoreBackup,
  resolveOrphanInstallState,
  verifyInstallRecord,
} from './codex-hook-verify.js';

/**
 * WP6 T06-05: managed Codex PreCompact/SessionEnd hook lifecycle (T00-05 go).
 * dry-run/install/restore/uninstall reuse SafePath, the scope operation lock,
 * exact snapshots and rollback. Only the two managed events are touched; the
 * installed command is a fast deterministic receipt, never a model call. Trust
 * review stays with the official `/hooks` flow; Kyrbis never auto-trusts.
 * Real Codex firing remains not-measured until a real host run has evidence.
 */

export {
  codexHookCommand,
  codexPreCompactTimeoutSeconds,
  codexSessionEndTimeoutSeconds,
} from './codex-hook-document.js';
export type { CodexHookOptions, CodexHookPlan } from './codex-hook-plan.js';
export { codexHookPaths } from './codex-hook-record.js';

/** Install only the managed PreCompact/SessionEnd receipt hooks. */
export function installCodexHooks(scope: Adapter, options: CodexHookOptions): CodexHookPlan {
  const paths = codexHookPaths(scope.home);
  const hookCommand = codexHookCommand(options.nodePath ?? process.execPath, options.runtimeEntry);
  const plan = basePlan('install', paths, hookCommand, Boolean(options.dryRun));
  const { content, document } = readHooksDocument(paths.target);
  plan.beforeDigest = content === null ? null : sha256(content);
  plan.preservedHooks = countPreservedHandlers(document);
  const rendered = renderDocument(withManagedGroups(document, hookCommand));
  plan.afterDigest = sha256(rendered);
  if (options.dryRun) {
    if (content === rendered)
      verifyInstallRecord(paths, plan, hookCommand, options, rendered, true);
    else if (
      !resolveOrphanInstallState(
        paths,
        plan,
        hookCommand,
        options,
        { content, document },
        rendered,
        true,
      )
    ) {
      plan.action = 'install';
      plan.reasonCode = 'hooks-install-ready';
    }
    return plan;
  }
  assertHookPaths(paths);
  withScopeLocks([scope], () => {
    // Re-read under the lock: a target changed after the plan is merged from
    // the fresh bytes, never overwritten with the stale rendered document.
    const fresh = readHooksDocument(paths.target);
    const freshRendered = renderDocument(withManagedGroups(fresh.document, hookCommand));
    plan.beforeDigest = fresh.content === null ? null : sha256(fresh.content);
    plan.preservedHooks = countPreservedHandlers(fresh.document);
    plan.afterDigest = sha256(freshRendered);
    if (fresh.content === freshRendered) {
      verifyInstallRecord(paths, plan, hookCommand, options, freshRendered, false);
      return;
    }
    // No record + managed bytes or an existing backup: recover or conflict;
    // a normal install here would overwrite the unproven pre-install backup.
    if (resolveOrphanInstallState(paths, plan, hookCommand, options, fresh, freshRendered, false))
      return;
    lifecycleTransaction(mutableHookPaths(paths), () => {
      const record: CodexHookRecord = {
        schemaVersion: 1,
        kind: 'codex-hooks',
        installedAt: new Date().toISOString(),
        target: paths.target,
        backup: { path: paths.backup, existed: fresh.content !== null },
        hookCommand,
        contentDigest: sha256(freshRendered),
        runtimeEntry: options.runtimeEntry,
        node: options.nodePath ?? process.execPath,
      };
      if (fresh.content !== null) atomicWrite(paths.backup, fresh.content, 0o600);
      else removeExact(paths.backup);
      atomicWrite(paths.target, freshRendered, 0o644);
      atomicWrite(paths.record, `${JSON.stringify(record, null, 2)}\n`, 0o600);
    });
    plan.action = 'install';
    plan.reasonCode = 'hooks-install-ready';
  });
  return plan;
}

/** Restore the exact pre-install hooks.json from the recorded backup. */
export function restoreCodexHooks(scope: Adapter, options: CodexHookOptions): CodexHookPlan {
  const paths = codexHookPaths(scope.home);
  const hookCommand = codexHookCommand(options.nodePath ?? process.execPath, options.runtimeEntry);
  const plan = basePlan('restore', paths, hookCommand, Boolean(options.dryRun));
  const record = readHookRecord(paths);
  if (!record) {
    throw new KyrbisError('STATE_CONFLICT', 'No managed Codex hook installation record exists', 3, {
      reason: 'hooks-not-installed',
    });
  }
  if (record.backup.path !== paths.backup) {
    throw new KyrbisError(
      'INTEGRITY_ERROR',
      `Codex hook record backup path does not match the managed layout: ${record.backup.path}`,
      3,
    );
  }
  const { content } = readHooksDocument(paths.target);
  plan.beforeDigest = content === null ? null : sha256(content);
  if (content !== null && plan.beforeDigest !== record.contentDigest && !options.force) {
    throw new KyrbisError(
      'SAFETY_CONFLICT',
      'Codex hooks file changed after install; restore requires --force to overwrite the modification',
      3,
      { reason: 'hooks-modified' },
    );
  }
  if (record.backup.existed) {
    assertSafePath(paths.home, record.backup.path);
    if (isSymlink(record.backup.path)) {
      throw new KyrbisError(
        'SAFETY_CONFLICT',
        `Codex hook backup is a symbolic link: ${record.backup.path}`,
        3,
      );
    }
  }
  const backupContent = record.backup.existed ? readFileSync(record.backup.path, 'utf8') : null;
  plan.afterDigest = backupContent === null ? null : sha256(backupContent);
  plan.action = 'restore';
  plan.reasonCode = 'hooks-restore-ready';
  if (options.dryRun) return plan;
  assertHookPaths(paths);
  withScopeLocks([scope], () => {
    // Re-read under the lock: restore never writes bytes validated only against
    // a pre-lock snapshot of the record, target or backup.
    const freshBackup = freshRestoreBackup(
      paths,
      plan,
      record,
      backupContent,
      Boolean(options.force),
    );
    lifecycleTransaction(mutableHookPaths(paths), () => {
      if (freshBackup === null) removeExact(paths.target);
      else atomicWrite(paths.target, freshBackup, 0o644);
      removeExact(paths.backup);
      removeExact(paths.record);
    });
  });
  return plan;
}

/** Remove only managed groups; unrelated user hooks survive the uninstall. */
export function uninstallCodexHooks(scope: Adapter, options: CodexHookOptions): CodexHookPlan {
  const paths = codexHookPaths(scope.home);
  const hookCommand = codexHookCommand(options.nodePath ?? process.execPath, options.runtimeEntry);
  const plan = basePlan('uninstall', paths, hookCommand, Boolean(options.dryRun));
  const record = readHookRecord(paths);
  const { content, document } = readHooksDocument(paths.target);
  plan.beforeDigest = content === null ? null : sha256(content);
  plan.preservedHooks = countPreservedHandlers(document);
  const cleaned = withoutManagedGroups(document);
  const rendered = renderDocument(cleaned);
  const removesTarget = Object.keys(cleaned).length === 0 && record?.backup.existed === false;
  plan.afterDigest = removesTarget ? null : sha256(rendered);
  if (content === null && !record) {
    plan.action = 'unchanged';
    plan.reasonCode = 'hooks-not-installed';
    return plan;
  }
  if (content !== null && content === rendered && !record) {
    plan.action = 'unchanged';
    plan.reasonCode = 'hooks-not-managed';
    return plan;
  }
  plan.action = 'uninstall';
  plan.reasonCode = 'hooks-uninstall-ready';
  if (options.dryRun) return plan;
  assertHookPaths(paths);
  withScopeLocks([scope], () => {
    // Re-read under the lock: a changed record conflicts; a changed target is
    // cleaned from the fresh bytes so concurrent user edits survive.
    const freshRecord = assertUninstallRecordUnchanged(paths, record);
    const fresh = readHooksDocument(paths.target);
    const freshCleaned = withoutManagedGroups(fresh.document);
    const freshRendered = renderDocument(freshCleaned);
    const freshRemovesTarget =
      Object.keys(freshCleaned).length === 0 && freshRecord?.backup.existed === false;
    plan.beforeDigest = fresh.content === null ? null : sha256(fresh.content);
    plan.preservedHooks = countPreservedHandlers(fresh.document);
    plan.afterDigest = freshRemovesTarget ? null : sha256(freshRendered);
    if (fresh.content === null && !freshRecord) {
      plan.action = 'unchanged';
      plan.reasonCode = 'hooks-not-installed';
      return;
    }
    if (fresh.content !== null && fresh.content === freshRendered && !freshRecord) {
      plan.action = 'unchanged';
      plan.reasonCode = 'hooks-not-managed';
      return;
    }
    lifecycleTransaction(mutableHookPaths(paths), () => {
      if (freshRemovesTarget) removeExact(paths.target);
      else if (fresh.content !== null) atomicWrite(paths.target, freshRendered, 0o644);
      removeExact(paths.backup);
      removeExact(paths.record);
    });
    plan.action = 'uninstall';
    plan.reasonCode = 'hooks-uninstall-ready';
  });
  return plan;
}
