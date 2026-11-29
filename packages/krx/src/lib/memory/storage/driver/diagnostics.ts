import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import type { SqliteObserver } from './contracts.js';

/**
 * Structured SQLite diagnostics. Events carry operation metadata only: never
 * SQL text, bound values, bodies, absolute paths or secrets. Delivery uses an
 * internal subscription registry (no file or stdio writes, zero work without
 * subscribers) plus an optional injected observer. Every listener and the
 * observer are isolated with their own try/catch so a diagnostic failure can
 * never change a database outcome or crash the process. We deliberately do not
 * publish through node:diagnostics_channel: Node defers a throwing subscriber's
 * error to an uncaughtException that a synchronous try/catch cannot intercept.
 */
export const sqliteConnectionChannelName = 'krx.sqlite.connection';
export const sqliteStatementChannelName = 'krx.sqlite.statement';

export type SqliteDiagnosticsChannel =
  | typeof sqliteConnectionChannelName
  | typeof sqliteStatementChannelName;

export type SqliteOperation = 'open' | 'close' | 'exec' | 'prepare' | 'get' | 'all' | 'run';

export interface SqliteDiagnosticEvent {
  operation: SqliteOperation;
  outcome: 'completed' | 'failed';
  durationMs: number;
  sqlDigest?: string;
  rowCount?: number;
  changes?: number;
  errorCode?: string;
}

const connectionOperations = new Set<SqliteOperation>(['open', 'close', 'exec']);
const subscribers = new Map<string, Map<symbol, SqliteObserver>>();

/**
 * Subscribe to one diagnostics channel; returns an unsubscribe function.
 * Listeners are invoked synchronously and each is isolated from the others and
 * from the database outcome.
 */
export function subscribeSqliteDiagnostics(
  channelName: SqliteDiagnosticsChannel,
  listener: SqliteObserver,
): () => void {
  let listeners = subscribers.get(channelName);
  if (!listeners) {
    listeners = new Map();
    subscribers.set(channelName, listeners);
  }
  // Bind the disposer to this exact registration, not to the listener function:
  // stale/repeated disposal and duplicate functions must not cancel newer work.
  const registration = Symbol(channelName);
  listeners.set(registration, listener);
  return () => {
    const current = subscribers.get(channelName);
    if (!current) return;
    current.delete(registration);
    if (current.size === 0) subscribers.delete(channelName);
  };
}

function hasSqliteDiagnosticsListeners(channelName: string): boolean {
  const listeners = subscribers.get(channelName);
  return listeners !== undefined && listeners.size > 0;
}

function channelFor(operation: SqliteOperation): SqliteDiagnosticsChannel {
  return connectionOperations.has(operation)
    ? sqliteConnectionChannelName
    : sqliteStatementChannelName;
}

function sqlDigest(sql: string): string {
  return createHash('sha256').update(sql).digest('hex');
}

/** Only stable identifier-shaped codes; never error messages or payloads. */
function safeErrorCode(error: unknown): string {
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? (error as { code: unknown }).code
      : undefined;
  if (typeof code === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(code)) return code;
  return 'sqlite-operation-failed';
}

function publish(event: SqliteDiagnosticEvent, observer?: SqliteObserver): void {
  const listeners = subscribers.get(channelFor(event.operation));
  if (listeners) {
    // Snapshot so a listener that (un)subscribes mid-delivery cannot skip or
    // repeat its peers; each call is isolated from the rest.
    for (const listener of [...listeners.values()]) {
      try {
        listener(event);
      } catch {
        // Diagnostic-only failure; the database outcome stays authoritative.
      }
    }
  }
  if (!observer) return;
  try {
    observer(event);
  } catch {
    // Diagnostic-only failure; the database outcome stays authoritative.
  }
}

/** Time one driver operation and publish a sanitized completed/failed event. */
export function withSqliteDiagnostics<T>(
  operation: SqliteOperation,
  sql: string | undefined,
  observer: SqliteObserver | undefined,
  action: () => T,
  summarize?: (result: T) => { rowCount?: number; changes?: number },
): T {
  const channelName = channelFor(operation);
  // Fast-path: with no registered listener and no observer there is nothing to
  // deliver, so skip timing, hashing, event construction and summarization and
  // let the action (and any exception) pass straight through.
  if (!observer && !hasSqliteDiagnosticsListeners(channelName)) return action();
  const startedAt = performance.now();
  const digest = sql === undefined ? undefined : sqlDigest(sql);
  try {
    const result = action();
    publish(
      {
        operation,
        outcome: 'completed',
        durationMs: performance.now() - startedAt,
        ...(digest === undefined ? {} : { sqlDigest: digest }),
        ...(summarize ? summarize(result) : {}),
      },
      observer,
    );
    return result;
  } catch (error) {
    publish(
      {
        operation,
        outcome: 'failed',
        durationMs: performance.now() - startedAt,
        ...(digest === undefined ? {} : { sqlDigest: digest }),
        errorCode: safeErrorCode(error),
      },
      observer,
    );
    throw error;
  }
}
