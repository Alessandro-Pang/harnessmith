import { lstatSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { toPosixPath } from '../filesystem/posix-path.js';
import { sha256Text } from '../filesystem/sha256.js';
import { isExcludedMemoryArtifact, managedMemoryEntries } from '../memory/memory-path.js';

export interface MigrationEntry {
  path: string;
  content: string;
  sha256: string;
}

export function migrationEntries(memoryRoot: string): MigrationEntry[] {
  const entries: MigrationEntry[] = [];
  let totalBytes = 0;
  for (const entry of managedMemoryEntries(memoryRoot)) {
    if (entry.kind !== 'file' || isExcludedMemoryArtifact(memoryRoot, entry.path)) continue;
    const path = toPosixPath(relative(memoryRoot, entry.path));
    if (path === '.gitignore' || path === '.ignore') continue;
    const stat = lstatSync(entry.path);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) {
      throw new Error(`Migration source must be a non-linked regular file: ${entry.path}`);
    }
    const bytes = readFileSync(entry.path);
    const content = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    totalBytes += bytes.length;
    if (totalBytes > 64 * 1024 * 1024) throw new Error('Migration source byte budget exceeded');
    entries.push({ path, content, sha256: sha256Text(content) });
  }
  return entries.sort((left, right) => left.path.localeCompare(right.path));
}

export function migrationSourceDigest(entries: MigrationEntry[]): string {
  return sha256Text(JSON.stringify(entries.map(({ path, sha256 }) => ({ path, sha256 }))));
}

export function migrationEntryPath(memoryRoot: string, path: string): string {
  return join(memoryRoot, ...path.split('/'));
}
