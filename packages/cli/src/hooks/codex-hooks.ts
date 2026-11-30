import { readFileSync } from 'node:fs';
import { atomicWrite } from '@kyrbis/shared/filesystem/atomic-write';
import { assertSafePath, isSymlink } from '@kyrbis/shared/filesystem/path';
import { lifecycleTransaction } from '../installation/lifecycle/lifecycle-transaction.js';
import { withScopeLocks } from '../installation/operation-lock.js';
import { KyrbisError } from '../shared/errors.js';
import { removeExact } from '../shared/files.js';
import type { Adapter } from '../shared/types.js';
import {
  type CodexHookManagedEvent,
  codexHookCommand,
  codexHookManagedEvents,
  codexHookTrustNotice,
  codexPreCompactTimeoutSeconds,
  codexSessionEndTimeoutSeconds,
  countPreservedHandlers,
  readHooksDocument,
  renderDocument,
  sha256,
  withManagedGroups,
  withoutManagedGroups,
} from './codex-hook-document.js';
import {
  assertHookPaths,
  type CodexHookPaths,
  type CodexHookRecord,
  codexHookPaths,
  mutableHookPaths,
  readHookRecord,
} from './codex-hook-record.js';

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
export { codexHookPaths } from './codex-hook-record.js';

export interface CodexHookPlan {
  command: 'install' | 'restore' | 'uninstall';
  action: 'install' | 'unchanged' | 'restore' | 'uninstall' | 'conflict';
  target: string;
  record: string;
  dryRun: boolean;
  managedEvents: readonly CodexHookManagedEvent[];
  hookCommand: string;
  timeouts: { PreCompact: number; SessionEnd: number };
  trust: typeof codexHookTrustNotice;
  beforeDigest: string | null;
  afterDigest: string | null;
  preservedHooks: number;
  reasonCode: string;
}

function basePlan(
  command: CodexHookPlan['command'],
  paths: CodexHookPaths,
  hookCommand: string,
  dryRun: boolean,
): CodexHookPlan {
  return {
    command,
    action: 'unchanged',
    target: paths.target,
    record: paths.record,
    dryRun,
    managedEvents: codexHookManagedEvents,
    hookCommand,
    timeouts: {
      PreCompact: codexPreCompactTimeoutSeconds,
      SessionEnd: codexSessionEndTimeoutSeconds,
    },
    trust: codexHookTrustNotice,
    beforeDigest: null,
    afterDigest: null,
    preservedHooks: 0,
    reasonCode: 'hook-plan-ready',
  };
}

export interface CodexHookOptions {
  dryRun?: boolean;
  force?: boolean;
  nodePath?: string;
  runtimeEntry: string;
}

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
  if (content === rendered) {
    plan.action = 'unchanged';
    plan.reasonCode = 'hooks-already-managed';
    return plan;
  }
  plan.action = 'install';
  plan.reasonCode = 'hooks-install-ready';
  if (options.dryRun) return plan;
  assertHookPaths(paths);
  withScopeLocks([scope], () => {
    lifecycleTransaction(mutableHookPaths(paths), () => {
      const record: CodexHookRecord = {
        schemaVersion: 1,
        kind: 'codex-hooks',
        installedAt: new Date().toISOString(),
        target: paths.target,
        backup: { path: paths.backup, existed: content !== null },
        hookCommand,
        contentDigest: sha256(rendered),
        runtimeEntry: options.runtimeEntry,
        node: options.nodePath ?? process.execPath,
      };
      if (content !== null) atomicWrite(paths.backup, content, 0o600);
      else removeExact(paths.backup);
      atomicWrite(paths.target, rendered, 0o644);
      atomicWrite(paths.record, `${JSON.stringify(record, null, 2)}\n`, 0o600);
    });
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
    lifecycleTransaction(mutableHookPaths(paths), () => {
      if (backupContent === null) removeExact(paths.target);
      else atomicWrite(paths.target, backupContent, 0o644);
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
    lifecycleTransaction(mutableHookPaths(paths), () => {
      if (removesTarget) removeExact(paths.target);
      else if (content !== null) atomicWrite(paths.target, rendered, 0o644);
      removeExact(paths.backup);
      removeExact(paths.record);
    });
  });
  return plan;
}
