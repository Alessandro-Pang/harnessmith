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

/** Budget exhaustion is a structural result, never an `unavailable` error. */
export class WorkspaceBudgetExceededError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WorkspaceBudgetExceededError';
  }
}

/**
 * Hash one file within BOTH the per-file cap and the remaining aggregate
 * budget: the caller passes `min(maxFileBytes, maxBytes - bytesHashed)` as the
 * per-file limit so a single large file can never push the aggregate past its
 * limit before the check. The in-loop checks keep the absolute aggregate cap
 * (`maxBytes`, compared against the cumulative counter) separate from the
 * per-file remaining budget (compared against this file's own read bytes);
 * mixing the two double-deducts the already-hashed bytes. The shared counter
 * keeps the reported bytes exact on exhaustion.
 */
function hashFile(
  path: string,
  hash: ReturnType<typeof createHash>,
  deadline: number,
  fileLimit: number,
  maxBytes: number,
  counter: { bytes: number },
): void {
  const stat = lstatSync(path);
  if (stat.size > fileLimit) {
    throw new WorkspaceBudgetExceededError(
      `Workspace digest byte budget exhausted: ${path} exceeds the remaining ${fileLimit} bytes`,
    );
  }
  const descriptor = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  const buffer = Buffer.allocUnsafe(64 * 1024);
  let fileBytes = 0;
  try {
    while (true) {
      if (Date.now() > deadline) {
        throw new WorkspaceBudgetExceededError('Workspace digest time budget exhausted');
      }
      const length = readSync(descriptor, buffer, 0, buffer.length, null);
      if (length === 0) return;
      if (counter.bytes + length > maxBytes) {
        throw new WorkspaceBudgetExceededError(
          `Workspace digest byte budget exhausted: ${counter.bytes + length} bytes, ${maxBytes} limit`,
        );
      }
      if (fileBytes + length > fileLimit) {
        throw new WorkspaceBudgetExceededError(
          `Workspace digest byte budget exhausted: ${path} exceeds the per-file ${fileLimit} byte budget`,
        );
      }
      fileBytes += length;
      counter.bytes += length;
      hash.update(buffer.subarray(0, length));
    }
  } finally {
    closeSync(descriptor);
  }
}

export interface WorkspaceHashLimits {
  maxFileBytes: number;
  maxBytes: number;
  deadline: number;
}

/** Deterministic hash of the status/index identity plus every changed path. */
export function hashWorkspacePaths(
  root: string,
  paths: readonly string[],
  status: Buffer,
  indexState: Buffer,
  limits: WorkspaceHashLimits,
  counter: { bytes: number },
): string {
  const hash = createHash('sha256');
  hash.update('harness-workspace-v1\0');
  hash.update(status);
  hash.update('\0index\0');
  hash.update(indexState);
  for (const name of paths) {
    if (Date.now() > limits.deadline) {
      throw new WorkspaceBudgetExceededError('Workspace digest time budget exhausted');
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
      hashFile(
        path,
        hash,
        limits.deadline,
        Math.min(limits.maxFileBytes, limits.maxBytes - counter.bytes),
        limits.maxBytes,
        counter,
      );
    } else if (stat.isSymbolicLink()) {
      hash.update(`symlink:${readlinkSync(path)}\0`);
    } else if (stat.isDirectory()) hash.update('directory\0');
    else hash.update('other\0');
  }
  return hash.digest('hex');
}
