import { randomUUID } from 'node:crypto';
import { existsSync, linkSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { atomicWrite } from '@harnessmith/shared/filesystem/atomic-write';
import { entryExists } from '@harnessmith/shared/filesystem/path';
import writeFileAtomic from 'write-file-atomic';
import type { IgnoreFile } from './types.js';

export function timestamp(date = new Date()): string {
  return date.toISOString().replaceAll(':', '').replaceAll('.', '-');
}

/** Atomically publish a complete file without replacing any existing directory entry. */
export function atomicWriteExclusive(path: string, content: string, mode = 0o644): void {
  mkdirSync(dirname(path), { recursive: true });
  const staged = `${path}.${process.pid}.${randomUUID()}.tmp`;
  try {
    writeFileAtomic.sync(staged, content, { mode });
    linkSync(staged, path);
  } finally {
    rmSync(staged, { force: true });
  }
}

/** Remove `path` itself (never following a symlink), including dangling symlinks. */
export function removeExact(path: string): void {
  if (entryExists(path)) rmSync(path, { recursive: true, force: true });
}

export function readJson(path: string): unknown {
  if (!existsSync(path)) return null;
  return JSON.parse(readFileSync(path, 'utf8'));
}

export function replaceManagedBlock(
  path: string,
  marker: string,
  lines: string[] = [],
  { preserveEmpty = false }: Pick<IgnoreFile, 'preserveEmpty'> = {},
): boolean {
  const start = `# >>> ${marker}`;
  const end = `# <<< ${marker}`;
  const current = existsSync(path) ? readFileSync(path, 'utf8') : '';
  const expression = new RegExp(
    `(?:^|\\n)${escapeRegExp(start)}\\n[\\s\\S]*?${escapeRegExp(end)}(?:\\n|$)`,
    'g',
  );
  const clean = current.replace(expression, '\n').replace(/^\n+|\n+$/g, '');
  const block = lines.length > 0 ? `${start}\n${lines.join('\n')}\n${end}` : '';
  const next = [clean, block].filter(Boolean).join(clean && block ? '\n\n' : '');
  if (next === current.replace(/\n$/, '')) return false;
  if (!next && existsSync(path) && preserveEmpty) atomicWrite(path, '');
  else if (!next && existsSync(path)) removeExact(path);
  else if (next) atomicWrite(path, `${next}\n`);
  return true;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
