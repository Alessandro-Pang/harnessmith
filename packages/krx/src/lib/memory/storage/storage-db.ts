import './sqlite-warning.js';
import { chmodSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { assertSafePath } from '@kyrbis/shared/filesystem/path';
import type { SqliteConnection, SqliteObserver } from './driver/contracts.js';
import { openNodeSqlite } from './driver/node-sqlite.js';
import { StorageFailureError } from './storage-errors.js';
import { assertManagedRegularFile, storageFileMode } from './storage-files.js';
import { assertStorageUserVersion, createStorageSchema } from './storage-schema.js';

/**
 * Single frozen driver: the built-in `node:sqlite` synchronous API (T00-08),
 * wrapped by `./driver/node-sqlite.ts`. This module owns path safety, PRAGMAs,
 * WAL, synchronous=FULL and the busy timeout. Every connection enables foreign
 * keys; write transactions use BEGIN IMMEDIATE. `busy_timeout` only covers
 * SQLite-internal waiting and never replaces the Memory root lock.
 */
const storageBusyTimeoutMs = 5_000;
export const storageQueryRowLimit = 256;

export function storageDbPath(root: string): string {
  return join(root, 'metadata.sqlite');
}

/** DB and any existing WAL/SHM sidecars must be non-linked regular 0600 files. */
function assertStorageFileSafety(root: string): void {
  const path = storageDbPath(root);
  assertManagedRegularFile(root, path, 'Memory SQLite database');
  for (const suffix of ['-wal', '-shm']) {
    const sidecar = `${path}${suffix}`;
    if (existsSync(sidecar)) {
      assertManagedRegularFile(root, sidecar, `Memory SQLite sidecar ${suffix}`);
    }
  }
}

export interface OpenStorageOptions {
  readOnly?: boolean;
  observer?: SqliteObserver | undefined;
}

export function openStorageDb(
  root: string,
  { readOnly = false, observer }: OpenStorageOptions = {},
): SqliteConnection {
  const path = storageDbPath(root);
  assertSafePath(root, path);
  if (!existsSync(path)) {
    throw new StorageFailureError(
      'storage-inconsistent',
      `Memory SQLite database is missing: ${path}`,
    );
  }
  assertStorageFileSafety(root);
  const db = openNodeSqlite(path, { readOnly, observer });
  try {
    db.exec(`PRAGMA busy_timeout = ${storageBusyTimeoutMs}`);
    db.exec('PRAGMA foreign_keys = ON');
    if (!readOnly) {
      db.exec('PRAGMA journal_mode = WAL');
      db.exec('PRAGMA synchronous = FULL');
    }
    assertStorageUserVersion(db);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export interface CreateStorageOptions {
  observer?: SqliteObserver | undefined;
}

/** Clean-install creation of the per-root database; never overwrites an existing DB. */
export function createStorageDb(
  root: string,
  { observer }: CreateStorageOptions = {},
): SqliteConnection {
  const path = storageDbPath(root);
  assertSafePath(root, path);
  if (existsSync(path)) {
    throw new StorageFailureError('layout-occupied', `Memory SQLite already exists: ${path}`);
  }
  const db = openNodeSqlite(path, { observer });
  try {
    db.exec(`PRAGMA busy_timeout = ${storageBusyTimeoutMs}`);
    db.exec('PRAGMA foreign_keys = ON');
    db.exec('PRAGMA journal_mode = WAL');
    db.exec('PRAGMA synchronous = FULL');
    createStorageSchema(db);
    // The managed creator emits contract-mode files directly; SQLite creates
    // WAL/SHM with the DB mode, so 0600 here keeps every later open valid.
    if (process.platform !== 'win32') {
      chmodSync(path, storageFileMode);
      for (const suffix of ['-wal', '-shm']) {
        const sidecar = `${path}${suffix}`;
        if (existsSync(sidecar)) chmodSync(sidecar, storageFileMode);
      }
    }
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export function withStorageDb<T>(
  root: string,
  operation: (db: SqliteConnection) => T,
  options: OpenStorageOptions = {},
): T {
  const db = openStorageDb(root, options);
  try {
    return operation(db);
  } finally {
    db.close();
  }
}

/** BEGIN IMMEDIATE transaction; rollback on failure, never swallow errors. */
export function withImmediateTransaction<T>(db: SqliteConnection, operation: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  let result: T;
  try {
    result = operation();
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // The transaction may already be aborted; the original error stays authoritative.
    }
    throw error;
  }
  db.exec('COMMIT');
  return result;
}

/** Bounded row read: the SQL must carry its own LIMIT; this enforces the cap. */
export function boundedAll<T>(
  db: SqliteConnection,
  sql: string,
  params: ReadonlyArray<string | number | null>,
  maxRows = storageQueryRowLimit,
): T[] {
  if (!/\bLIMIT\b/i.test(sql)) {
    throw new Error('Bounded storage queries must declare an explicit LIMIT');
  }
  const rows = db.prepare(sql).all(...params) as T[];
  if (rows.length > maxRows) {
    throw new StorageFailureError(
      'storage-inconsistent',
      `Storage query exceeded its ${maxRows} row budget`,
    );
  }
  return rows;
}

export function countRows(db: SqliteConnection, table: string, where = ''): number {
  if (!/^[a-z_]+$/.test(table)) throw new Error(`Invalid storage table name: ${table}`);
  const sql = `SELECT COUNT(*) AS total FROM ${table}${where ? ` WHERE ${where}` : ''}`;
  const row = db.prepare(sql).get() as { total?: number } | undefined;
  return row?.total ?? 0;
}
