import { lstatSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { sha256Prefixed as sha256Text } from '@harnessmith/shared/text/sha256';
import { toPosixPath } from '../filesystem/posix-path.js';
import { isExcludedMemoryArtifact, managedMemoryEntries } from '../memory/core/memory-path.js';

export interface MemoryTreeEntry {
  path: string;
  content: string;
  sha256: string;
}

/** Bounded, deterministic snapshot of the managed Memory tree (no ignore files). */
export function memoryTreeEntries(memoryRoot: string): MemoryTreeEntry[] {
  const entries: MemoryTreeEntry[] = [];
  let totalBytes = 0;
  for (const entry of managedMemoryEntries(memoryRoot)) {
    if (entry.kind !== 'file' || isExcludedMemoryArtifact(memoryRoot, entry.path)) continue;
    const path = toPosixPath(relative(memoryRoot, entry.path));
    if (path === '.gitignore' || path === '.ignore') continue;
    const stat = lstatSync(entry.path);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) {
      throw new Error(`Memory tree source must be a non-linked regular file: ${entry.path}`);
    }
    const bytes = readFileSync(entry.path);
    const content = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    totalBytes += bytes.length;
    if (totalBytes > 64 * 1024 * 1024) throw new Error('Memory tree byte budget exceeded');
    entries.push({ path, content, sha256: sha256Text(content) });
  }
  return entries.sort((left, right) => left.path.localeCompare(right.path));
}

export function memoryTreeDigest(entries: MemoryTreeEntry[]): string {
  return sha256Text(JSON.stringify(entries.map(({ path, sha256 }) => ({ path, sha256 }))));
}

export function memoryEntryPath(memoryRoot: string, path: string): string {
  return join(memoryRoot, ...path.split('/'));
}
