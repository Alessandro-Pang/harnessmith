import { sep } from 'node:path';
import { createDigestBudget, digestPath } from '@kyrbis/shared/filesystem/digest';
import { GitOutputBudgetError, type ProjectGitBudget, projectGitRaw } from './project-git.js';
import { hashWorkspacePaths, WorkspaceBudgetExceededError } from './project-workspace-hash.js';

/**
 * Workspace digest hard budget (design §4.1/WP3): at most 5,000 changed files
 * and 32 MiB of hashed file content. Exhaustion is reported structurally, never
 * disguised as an empty/clean workspace. The same contract bounds the local
 * (non-Git) fallback.
 */
export const workspaceDigestFileLimit = 5_000;
export const workspaceDigestByteLimit = 32 * 1024 * 1024;

const workspaceBudget = {
  maxFiles: workspaceDigestFileLimit,
  maxBytes: workspaceDigestByteLimit,
  maxFileBytes: 128 * 1024 * 1024,
  maxDurationMs: 30_000,
};

export interface WorkspaceDigestReport {
  status: 'ok' | 'budget-exhausted' | 'unavailable';
  digest: string | null;
  changedFiles: number;
  bytesHashed: number;
  fileLimit: number;
  byteLimit: number;
  reason: string | null;
}

function baseReport(): WorkspaceDigestReport {
  return {
    status: 'ok',
    digest: null,
    changedFiles: 0,
    bytesHashed: 0,
    fileLimit: workspaceBudget.maxFiles,
    byteLimit: workspaceBudget.maxBytes,
    reason: null,
  };
}

function changedPaths(status: Buffer): string[] {
  const entries = status.toString('utf8').split('\0');
  const paths = new Set<string>();
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index];
    if (!entry) continue;
    const state = entry.slice(0, 2);
    paths.add(entry.slice(3));
    const renamedPath = entries[index + 1];
    if (/[RC]/.test(state) && renamedPath) {
      index += 1;
      paths.add(renamedPath);
    }
  }
  return [...paths].sort();
}

export function workspaceDigest(root: string, budget: ProjectGitBudget): WorkspaceDigestReport {
  const base = baseReport();
  let status: Buffer | null;
  let indexState: Buffer | null;
  try {
    // Producer-side caps: Git stdout is stopped at the aggregate budget instead
    // of being fully buffered first; the index read only gets the remaining bytes.
    status = projectGitRaw(
      root,
      ['status', '--porcelain=v1', '-z', '--untracked-files=all'],
      budget,
      workspaceBudget.maxBytes,
    );
    const remaining = status === null ? 0 : workspaceBudget.maxBytes - status.length;
    indexState =
      status === null || remaining < 1
        ? null
        : projectGitRaw(
            root,
            ['diff', '--cached', '--raw', '--no-abbrev', '-z'],
            budget,
            remaining,
          );
  } catch (error) {
    if (error instanceof GitOutputBudgetError) {
      return {
        ...base,
        status: 'budget-exhausted',
        reason: `Workspace Git output budget-exhausted at the ${error.maxOutputBytes} byte producer limit`,
      };
    }
    throw error;
  }
  if (!status || !indexState) {
    if (status && workspaceBudget.maxBytes - status.length < 1) {
      return {
        ...base,
        status: 'budget-exhausted',
        bytesHashed: status.length,
        reason: `Workspace digest byte budget exhausted: ${status.length} status bytes, ${workspaceBudget.maxBytes} limit`,
      };
    }
    return { ...base, status: 'unavailable', reason: 'Workspace status is unavailable' };
  }
  const paths = changedPaths(status);
  base.changedFiles = paths.length;
  if (paths.length > workspaceBudget.maxFiles) {
    return {
      ...base,
      status: 'budget-exhausted',
      reason: `Workspace digest file budget exhausted: ${paths.length} changed files, ${workspaceBudget.maxFiles} limit`,
    };
  }
  const counter = { bytes: status.length + indexState.length };
  try {
    const hex = hashWorkspacePaths(
      root,
      paths,
      status,
      indexState,
      {
        maxFileBytes: workspaceBudget.maxFileBytes,
        maxBytes: workspaceBudget.maxBytes,
        deadline: Date.now() + workspaceBudget.maxDurationMs,
      },
      counter,
    );
    base.bytesHashed = counter.bytes;
    base.digest = `sha256:${hex}`;
    return base;
  } catch (error) {
    if (error instanceof WorkspaceBudgetExceededError) {
      return {
        ...base,
        bytesHashed: counter.bytes,
        status: 'budget-exhausted',
        reason: error.message,
      };
    }
    return {
      ...base,
      bytesHashed: counter.bytes,
      status: 'unavailable',
      reason: `Workspace digest unavailable: ${String(error)}`,
    };
  }
}

/**
 * Local (non-Git) fallback under the same 5000 files / 32 MiB contract. Budget
 * exhaustion and errors are structural reports, never a silent null that could
 * be mistaken for a clean workspace.
 */
export function localWorkspaceDigest(root: string): WorkspaceDigestReport {
  const base = baseReport();
  try {
    const budget = createDigestBudget({
      maxEntries: workspaceBudget.maxFiles,
      maxBytes: workspaceBudget.maxBytes,
      maxFileBytes: workspaceBudget.maxFileBytes,
      maxDurationMs: workspaceBudget.maxDurationMs,
    });
    const digest = digestPath(root, {
      exclude: (path) =>
        path === '.git' ||
        path.startsWith(`.git${sep}`) ||
        path === '.agent-docs' ||
        path.startsWith(`.agent-docs${sep}`),
      budget,
    });
    if (!digest) {
      return { ...base, status: 'unavailable', reason: 'Local workspace digest is unavailable' };
    }
    return { ...base, digest: `sha256:${digest}`, bytesHashed: budget.bytes };
  } catch (error) {
    const message = String(error instanceof Error ? error.message : error);
    if (/budget exceeded/i.test(message)) {
      return {
        ...base,
        status: 'budget-exhausted',
        reason: `Local workspace digest budget-exhausted: ${message}`,
      };
    }
    return {
      ...base,
      status: 'unavailable',
      reason: `Local workspace digest unavailable: ${message}`,
    };
  }
}
