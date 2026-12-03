import {
  type CodexHookManagedEvent,
  codexHookManagedEvents,
  codexHookTrustNotice,
  codexPreCompactTimeoutSeconds,
  codexSessionEndTimeoutSeconds,
} from './codex-hook-document.js';
import type { CodexHookPaths } from './codex-hook-record.js';

/** Plan shape and defaults shared by the managed hook lifecycle commands. */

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

export function basePlan(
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
