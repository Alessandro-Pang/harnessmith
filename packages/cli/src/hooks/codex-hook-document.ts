import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { entryExists, isSymlink } from '@kyrbis/shared/filesystem/path';
import { KyrbisError } from '../shared/errors.js';

/**
 * Managed Codex hooks document contract (official learn.chatgpt.com/docs/hooks):
 * user hooks live at `$CODEX_HOME/hooks.json`; non-managed hooks must be
 * reviewed and trusted via `/hooks` before they run. This module only parses,
 * merges and renders the document — it never writes trust and never touches
 * unrelated hooks or top-level fields.
 */

export const codexHookManagedEvents = ['PreCompact', 'SessionEnd'] as const;
export type CodexHookManagedEvent = (typeof codexHookManagedEvents)[number];

const managedStatusMessage = 'Kyrbis managed host-signal receipt';
const maximumHooksFileBytes = 1024 * 1024;

/** Official SessionEnd limit: synchronous advisory, default 1s, maximum 3s. */
export const codexSessionEndTimeoutSeconds = 3;
export const codexPreCompactTimeoutSeconds = 5;

export interface CodexHookTrustNotice {
  state: 'review-required';
  nextAction: string;
}

export const codexHookTrustNotice: CodexHookTrustNotice = {
  state: 'review-required',
  nextAction:
    'Open /hooks in Codex to review and trust the installed definitions; new or changed hooks are skipped until trusted. Kyrbis never auto-trusts hooks.',
};

interface HookHandler {
  type?: unknown;
  command?: unknown;
  statusMessage?: unknown;
  timeout?: unknown;
  [key: string]: unknown;
}

interface HookGroup {
  matcher?: unknown;
  hooks?: unknown;
  [key: string]: unknown;
}

export interface HooksDocument {
  hooks?: Record<string, unknown>;
  [key: string]: unknown;
}

export function sha256(content: string): string {
  return `sha256:${createHash('sha256').update(content).digest('hex')}`;
}

function quoteCommandPart(value: string): string {
  if (process.platform === 'win32') {
    // cmd.exe expands %VAR% and treats several characters specially; refuse a path
    // that cannot be quoted safely instead of emitting an ambiguous command.
    if (/[%!^&|<>"`]/u.test(value)) {
      throw new KyrbisError('SAFETY_CONFLICT', `Unsafe Codex hook path: ${value}`, 3);
    }
    return `"${value}"`;
  }
  // POSIX single quotes suppress every expansion, including $(...) and backticks;
  // double quotes would still let a hostile path execute a substitution.
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

/** Deterministic receipt command: absolute node + bundled Runtime, no PATH dependency. */
export function codexHookCommand(nodePath: string, runtimeEntry: string): string {
  return `${quoteCommandPart(nodePath)} ${quoteCommandPart(runtimeEntry)} host signal . --stdin --json`;
}

function managedHandler(hookCommand: string, timeout: number): HookHandler {
  return {
    type: 'command',
    command: hookCommand,
    timeout,
    statusMessage: managedStatusMessage,
  };
}

function managedGroups(hookCommand: string): Record<CodexHookManagedEvent, HookGroup[]> {
  return {
    PreCompact: [
      {
        matcher: 'manual|auto',
        hooks: [managedHandler(hookCommand, codexPreCompactTimeoutSeconds)],
      },
    ],
    SessionEnd: [{ hooks: [managedHandler(hookCommand, codexSessionEndTimeoutSeconds)] }],
  };
}

function isManagedGroup(group: unknown): boolean {
  if (!group || typeof group !== 'object') return false;
  const handlers = (group as HookGroup).hooks;
  if (!Array.isArray(handlers)) return false;
  return handlers.some(
    (handler) =>
      handler &&
      typeof handler === 'object' &&
      (handler as HookHandler).statusMessage === managedStatusMessage,
  );
}

export function readHooksDocument(path: string): {
  content: string | null;
  document: HooksDocument;
} {
  if (!entryExists(path)) return { content: null, document: {} };
  if (isSymlink(path)) {
    throw new KyrbisError('SAFETY_CONFLICT', `Codex hooks target is a symbolic link: ${path}`, 3);
  }
  const stat = statSync(path);
  if (!stat.isFile()) {
    throw new KyrbisError(
      'SAFETY_CONFLICT',
      `Codex hooks target is not a regular file: ${path}`,
      3,
    );
  }
  if (stat.size > maximumHooksFileBytes) {
    throw new KyrbisError(
      'SAFETY_CONFLICT',
      `Codex hooks file exceeds the 1 MiB budget: ${path}`,
      3,
    );
  }
  const content = readFileSync(path, 'utf8');
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch (error) {
    throw new KyrbisError(
      'SAFETY_CONFLICT',
      `Existing Codex hooks file is not valid JSON; refusing to modify it: ${path}`,
      3,
      { cause: error },
    );
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new KyrbisError(
      'SAFETY_CONFLICT',
      `Existing Codex hooks file must be a JSON object: ${path}`,
      3,
    );
  }
  const document = parsed as HooksDocument;
  if (document.hooks !== undefined) {
    if (!document.hooks || typeof document.hooks !== 'object' || Array.isArray(document.hooks)) {
      throw new KyrbisError(
        'SAFETY_CONFLICT',
        `Existing Codex hooks field must be an object: ${path}`,
        3,
      );
    }
    for (const [event, groups] of Object.entries(document.hooks)) {
      if (!Array.isArray(groups)) {
        throw new KyrbisError(
          'SAFETY_CONFLICT',
          `Existing Codex hook event ${event} must be an array of matcher groups: ${path}`,
          3,
        );
      }
    }
  }
  return { content, document };
}

export function countPreservedHandlers(document: HooksDocument): number {
  let count = 0;
  for (const groups of Object.values(document.hooks ?? {})) {
    if (!Array.isArray(groups)) continue;
    for (const group of groups) {
      if (isManagedGroup(group)) continue;
      const handlers = (group as HookGroup)?.hooks;
      if (Array.isArray(handlers)) count += handlers.length;
    }
  }
  return count;
}

/** Whether the document contains any Kyrbis-managed group. */
export function hasManagedGroups(document: HooksDocument): boolean {
  for (const groups of Object.values(document.hooks ?? {})) {
    if (!Array.isArray(groups)) continue;
    if (groups.some((group) => isManagedGroup(group))) return true;
  }
  return false;
}

/** Remove only Kyrbis-managed groups; every other hook stays untouched. */
export function withoutManagedGroups(document: HooksDocument): HooksDocument {
  const hooks: Record<string, unknown> = {};
  for (const [event, groups] of Object.entries(document.hooks ?? {})) {
    if (!Array.isArray(groups)) continue;
    const preserved = groups.filter((group) => !isManagedGroup(group));
    if (preserved.length > 0) hooks[event] = preserved;
  }
  const next: HooksDocument = { ...document };
  if (Object.keys(hooks).length > 0) next.hooks = hooks;
  else delete next.hooks;
  return next;
}

export function withManagedGroups(document: HooksDocument, hookCommand: string): HooksDocument {
  const cleaned = withoutManagedGroups(document);
  const hooks: Record<string, unknown> = { ...(cleaned.hooks ?? {}) };
  const additions = managedGroups(hookCommand);
  for (const event of codexHookManagedEvents) {
    const existing = hooks[event];
    const preserved = Array.isArray(existing) ? existing : [];
    hooks[event] = [...preserved, ...additions[event]];
  }
  return { ...cleaned, hooks };
}

export function renderDocument(document: HooksDocument): string {
  return `${JSON.stringify(document, null, 2)}\n`;
}
