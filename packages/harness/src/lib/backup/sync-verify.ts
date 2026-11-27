import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { readBoundedRegularFile } from '../filesystem/bounded-file.js';
import { managedMemoryEntries } from '../memory/memory-path.js';
import { sha256Text } from './backup-contract.js';
import { readSyncLocalDocument } from './sync-allowlist.js';

const maximumVerificationFileBytes = 64 * 1024 * 1024;

/** Files root initialization may create; existing files are never exempt. */
const initializationFileNames = ['README.md', 'core.md', '.gitignore', '.ignore'];

export function syncInitializationAllowlist(
  memoryRoot: string,
  before: Map<string, string>,
): Set<string> {
  const allowed = new Set<string>();
  for (const name of initializationFileNames) {
    const path = join(memoryRoot, name);
    if (!before.has(path)) allowed.add(path);
  }
  return allowed;
}

/**
 * Pre-commit boundary against the pre-initialization baseline: initialization
 * may only create its own files, and no existing non-target file (in particular
 * legacy ignore rules) may already have been rewritten when commit starts.
 */
export function assertSyncPreCommitBoundary(
  memoryRoot: string,
  before: Map<string, string>,
  targetPaths: ReadonlySet<string>,
): void {
  const current = snapshotMemoryFiles(memoryRoot);
  const initialization = syncInitializationAllowlist(memoryRoot, before);
  for (const [path, digest] of before) {
    if (targetPaths.has(path)) continue;
    if (current.get(path) !== digest) {
      throw new Error(
        `Sync initialization or drift modified a non-allowlist memory file before commit: ${path}`,
      );
    }
  }
  for (const path of current.keys()) {
    if (targetPaths.has(path) || before.has(path) || initialization.has(path)) continue;
    throw new Error(`Sync found an unexpected memory file before commit: ${path}`);
  }
}

/** Digest every managed memory file so apply can prove the allowlist boundary. */
export function snapshotMemoryFiles(memoryRoot: string): Map<string, string> {
  const snapshot = new Map<string, string>();
  for (const entry of managedMemoryEntries(memoryRoot)) {
    if (entry.kind !== 'file') continue;
    const stat = lstatSync(entry.path);
    if (!stat.isFile() || stat.isSymbolicLink()) {
      throw new Error(`Sync verification requires regular files: ${entry.path}`);
    }
    const content = readBoundedRegularFile(entry.path, {
      maxBytes: maximumVerificationFileBytes,
      subject: 'Sync verification file',
    }).content;
    snapshot.set(entry.path, sha256Text(content));
  }
  return snapshot;
}

export function assertSyncTargetsApplied(
  targets: Array<{ relPath: string; targetPath: string }>,
  staged: Map<string, string>,
): void {
  for (const { relPath, targetPath } of targets) {
    const expected = staged.get(relPath);
    if (expected === undefined) throw new Error(`Missing staged content: ${relPath}`);
    // The validated writer stores the canonical text bytes; compare raw octets
    // so a BOM (or any byte drift) can never pass as identical content.
    if (!readSyncLocalDocument(targetPath).bytes.equals(Buffer.from(expected, 'utf8'))) {
      throw new Error(`Sync target digest drift after apply: ${targetPath}`);
    }
  }
}

/** Independent verifier: nothing outside the allowlist may change or appear. */
export function assertNonAllowlistUnchanged(
  memoryRoot: string,
  before: Map<string, string>,
  allowlist: Set<string>,
): void {
  const after = snapshotMemoryFiles(memoryRoot);
  for (const [path, digest] of before) {
    if (allowlist.has(path)) continue;
    if (after.get(path) !== digest) {
      throw new Error(`Sync modified a non-allowlist memory file: ${path}`);
    }
  }
  for (const path of after.keys()) {
    if (allowlist.has(path) || before.has(path)) continue;
    throw new Error(`Sync created an unexpected memory file: ${path}`);
  }
}
