import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { assertSafePath, entryExists, isSymlink } from '@kyrbis/shared/filesystem/path';
import { KyrbisError } from '../shared/errors.js';

/** Managed hook paths and the single-layer installation record (schema 1). */

const hooksFileName = 'hooks.json';
const recordRelativePath = join('.kyrbis', 'codex-hooks.json');
const backupRelativePath = join('.kyrbis', 'hooks.json.backup');

export interface CodexHookPaths {
  home: string;
  target: string;
  record: string;
  backup: string;
}

export function codexHookPaths(home: string): CodexHookPaths {
  return {
    home,
    target: join(home, hooksFileName),
    record: join(home, recordRelativePath),
    backup: join(home, backupRelativePath),
  };
}

export function assertHookPaths(paths: CodexHookPaths): void {
  for (const path of [paths.target, paths.record, paths.backup]) {
    assertSafePath(paths.home, path);
    if (entryExists(path) && isSymlink(path)) {
      throw new KyrbisError('SAFETY_CONFLICT', `Codex hook path is a symbolic link: ${path}`, 3);
    }
  }
}

export interface CodexHookRecord {
  schemaVersion: 1;
  kind: 'codex-hooks';
  installedAt: string;
  target: string;
  backup: { path: string; existed: boolean };
  hookCommand: string;
  contentDigest: string;
  runtimeEntry: string;
  node: string;
}

export function readHookRecord(paths: CodexHookPaths): CodexHookRecord | null {
  if (!entryExists(paths.record)) return null;
  if (isSymlink(paths.record)) {
    throw new KyrbisError(
      'SAFETY_CONFLICT',
      `Codex hook record is a symbolic link: ${paths.record}`,
      3,
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(paths.record, 'utf8'));
  } catch (error) {
    throw new KyrbisError(
      'INTEGRITY_ERROR',
      `Codex hook record is unreadable: ${paths.record}`,
      3,
      {
        cause: error,
      },
    );
  }
  const record = parsed as CodexHookRecord;
  if (record?.schemaVersion !== 1 || record.kind !== 'codex-hooks') {
    throw new KyrbisError(
      'INTEGRITY_ERROR',
      `Unsupported Codex hook record schema; refusing lifecycle operations: ${paths.record}`,
      3,
    );
  }
  return record;
}

export function mutableHookPaths(paths: CodexHookPaths): Array<{ root: string; path: string }> {
  return [
    { root: paths.home, path: paths.target },
    { root: paths.home, path: paths.backup },
    { root: paths.home, path: paths.record },
  ];
}
