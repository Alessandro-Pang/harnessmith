import { createHash } from 'node:crypto';
import {
  closeSync,
  constants,
  existsSync,
  lstatSync,
  openSync,
  readlinkSync,
  readSync,
} from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { digestPath } from '@kyrbis/shared/filesystem/digest';
import { type ProjectGitBudget, projectGitRaw } from './project-git.js';

/**
 * Workspace digest hard budget (design §4.1/WP3): at most 5,000 changed files
 * and 32 MiB of hashed file content. Exhaustion is reported structurally, never
 * disguised as an empty/clean workspace.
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

function hashFile(path: string, hash: ReturnType<typeof createHash>, deadline: number): number {
  const stat = lstatSync(path);
  if (stat.size > workspaceBudget.maxFileBytes) throw new Error('Workspace file budget exceeded');
  const descriptor = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  const buffer = Buffer.allocUnsafe(64 * 1024);
  let bytes = 0;
  try {
    while (true) {
      if (Date.now() > deadline) throw new Error('Workspace digest time budget exceeded');
      const length = readSync(descriptor, buffer, 0, buffer.length, null);
      if (length === 0) return bytes;
      bytes += length;
      if (bytes > workspaceBudget.maxFileBytes) throw new Error('Workspace file budget exceeded');
      hash.update(buffer.subarray(0, length));
    }
  } finally {
    closeSync(descriptor);
  }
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
  const base: WorkspaceDigestReport = {
    status: 'ok',
    digest: null,
    changedFiles: 0,
    bytesHashed: 0,
    fileLimit: workspaceBudget.maxFiles,
    byteLimit: workspaceBudget.maxBytes,
    reason: null,
  };
  const status = projectGitRaw(
    root,
    ['status', '--porcelain=v1', '-z', '--untracked-files=all'],
    budget,
  );
  const indexState = projectGitRaw(
    root,
    ['diff', '--cached', '--raw', '--no-abbrev', '-z'],
    budget,
  );
  if (!status || !indexState) {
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
  try {
    const hash = createHash('sha256');
    const deadline = Date.now() + workspaceBudget.maxDurationMs;
    let bytes = status.length + indexState.length;
    hash.update('harness-workspace-v1\0');
    hash.update(status);
    hash.update('\0index\0');
    hash.update(indexState);
    for (const name of paths) {
      if (Date.now() > deadline) {
        return {
          ...base,
          bytesHashed: bytes,
          status: 'budget-exhausted',
          reason: 'Workspace digest time budget exhausted',
        };
      }
      hash.update(`path:${name}\0`);
      const path = resolve(root, name);
      const route = relative(root, path);
      if (route === '..' || route.startsWith(`..${sep}`) || isAbsolute(route)) {
        hash.update('unsafe\0');
        continue;
      }
      if (!existsSync(path)) {
        hash.update('missing\0');
        continue;
      }
      const stat = lstatSync(path);
      if (stat.isFile()) {
        hash.update(`file:${stat.mode & 0o777}:${stat.size}\0`);
        bytes += hashFile(path, hash, deadline);
        if (bytes > workspaceBudget.maxBytes) {
          return {
            ...base,
            bytesHashed: bytes,
            status: 'budget-exhausted',
            reason: `Workspace digest byte budget exhausted: ${bytes} bytes, ${workspaceBudget.maxBytes} limit`,
          };
        }
      } else if (stat.isSymbolicLink()) {
        hash.update(`symlink:${readlinkSync(path)}\0`);
      } else if (stat.isDirectory()) hash.update('directory\0');
      else hash.update('other\0');
    }
    base.bytesHashed = bytes;
    base.digest = `sha256:${hash.digest('hex')}`;
    return base;
  } catch (error) {
    return {
      ...base,
      status: 'unavailable',
      reason: `Workspace digest unavailable: ${String(error)}`,
    };
  }
}

export function localWorkspaceDigest(root: string): string | null {
  try {
    const digest = digestPath(root, {
      exclude: (path) =>
        path === '.git' ||
        path.startsWith(`.git${sep}`) ||
        path === '.agent-docs' ||
        path.startsWith(`.agent-docs${sep}`),
    });
    return digest ? `sha256:${digest}` : null;
  } catch {
    return null;
  }
}
