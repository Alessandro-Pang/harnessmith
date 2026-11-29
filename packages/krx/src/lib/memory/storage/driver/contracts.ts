/**
 * Internal SQLite driver contracts. Business code depends only on these
 * shapes; `node:sqlite` itself is loaded exclusively by `./node-sqlite.ts`.
 * The types mirror the frozen built-in driver (T00-08) without exposing it.
 */
import type { SqliteDiagnosticEvent } from './diagnostics.js';

export type SqliteInputValue = null | number | bigint | string | NodeJS.ArrayBufferView;
export type SqliteOutputValue = null | number | bigint | string | Uint8Array;

export interface SqliteRunResult {
  changes: number | bigint;
  lastInsertRowid: number | bigint;
}

export interface SqliteStatement {
  get(...params: SqliteInputValue[]): Record<string, SqliteOutputValue> | undefined;
  all(...params: SqliteInputValue[]): Record<string, SqliteOutputValue>[];
  run(...params: SqliteInputValue[]): SqliteRunResult;
}

export interface SqliteConnection {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
  close(): void;
}

/** Optional diagnostic sink; observer failures never change database outcomes. */
export type SqliteObserver = (event: SqliteDiagnosticEvent) => void;
