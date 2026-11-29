import '../sqlite-warning.js';
import { createRequire } from 'node:module';
import type { DatabaseSync, StatementSync } from 'node:sqlite';
import type {
  SqliteConnection,
  SqliteInputValue,
  SqliteObserver,
  SqliteOutputValue,
  SqliteRunResult,
  SqliteStatement,
} from './contracts.js';
import { withSqliteDiagnostics } from './diagnostics.js';

// Loaded through createRequire *after* the scoped warning filter above runs;
// a static ESM import would be hoisted past the filter in the bundled Runtime.
const { DatabaseSync: DatabaseSyncCtor } = createRequire(import.meta.url)(
  'node:sqlite',
) as typeof import('node:sqlite');

/**
 * The only module allowed to load `node:sqlite` (frozen driver T00-08). It
 * adapts native connections/statements to the internal contracts and adds
 * sanitized diagnostics. Path safety, PRAGMAs, WAL, synchronous=FULL, busy
 * timeout and schema ownership stay in `../storage-db.ts`; no statement
 * caching, fallback driver or persisted logging is added here.
 */
export interface NodeSqliteOpenOptions {
  readOnly?: boolean | undefined;
  observer?: SqliteObserver | undefined;
}

export function openNodeSqlite(
  path: string,
  { readOnly = false, observer }: NodeSqliteOpenOptions = {},
): SqliteConnection {
  return withSqliteDiagnostics('open', undefined, observer, () => {
    const native = new DatabaseSyncCtor(path, { readOnly, enableForeignKeyConstraints: true });
    return wrapConnection(native, observer);
  });
}

function wrapConnection(native: DatabaseSync, observer?: SqliteObserver): SqliteConnection {
  return {
    exec(sql) {
      withSqliteDiagnostics('exec', sql, observer, () => native.exec(sql));
    },
    prepare(sql) {
      return withSqliteDiagnostics('prepare', sql, observer, () =>
        wrapStatement(native.prepare(sql), sql, observer),
      );
    },
    close() {
      withSqliteDiagnostics('close', undefined, observer, () => native.close());
    },
  };
}

function wrapStatement(
  native: StatementSync,
  sql: string,
  observer?: SqliteObserver,
): SqliteStatement {
  return {
    get(...params: SqliteInputValue[]): Record<string, SqliteOutputValue> | undefined {
      return withSqliteDiagnostics('get', sql, observer, () => native.get(...params));
    },
    all(...params: SqliteInputValue[]): Record<string, SqliteOutputValue>[] {
      return withSqliteDiagnostics(
        'all',
        sql,
        observer,
        () => native.all(...params),
        (rows) => ({ rowCount: rows.length }),
      );
    },
    run(...params: SqliteInputValue[]): SqliteRunResult {
      return withSqliteDiagnostics(
        'run',
        sql,
        observer,
        () => native.run(...params),
        (result) => ({ changes: Number(result.changes) }),
      );
    },
  };
}
