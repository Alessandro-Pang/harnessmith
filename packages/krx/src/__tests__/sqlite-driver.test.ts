import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { onTestFinished, test, vi } from 'vitest';
import type { SqliteConnection, SqliteObserver } from '../lib/memory/storage/driver/contracts.js';
import {
  type SqliteDiagnosticEvent,
  sqliteConnectionChannelName,
  sqliteStatementChannelName,
  subscribeSqliteDiagnostics,
  withSqliteDiagnostics,
} from '../lib/memory/storage/driver/diagnostics.js';
import { openNodeSqlite } from '../lib/memory/storage/driver/node-sqlite.js';
import {
  createStorageDb,
  openStorageDb,
  withImmediateTransaction,
} from '../lib/memory/storage/storage-db.js';
import { packageRoot } from './helpers/harness.js';

/**
 * Real-database contract for the internal SQLite driver: CRUD, rollback and
 * close on temporary files, plus sanitized diagnostics. Events must never
 * carry SQL text, bound values, bodies, absolute paths or secrets, and an
 * observer failure must never change a database outcome.
 */
function freshDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

const sqlOperations = new Set(['exec', 'prepare', 'get', 'all', 'run']);
const allowedKeys = new Set([
  'operation',
  'outcome',
  'durationMs',
  'sqlDigest',
  'rowCount',
  'changes',
  'errorCode',
]);

function assertEventShape(event: SqliteDiagnosticEvent): void {
  assert.ok(['open', 'close', 'exec', 'prepare', 'get', 'all', 'run'].includes(event.operation));
  assert.ok(['completed', 'failed'].includes(event.outcome));
  assert.equal(typeof event.durationMs, 'number');
  assert.ok(Number.isFinite(event.durationMs) && event.durationMs >= 0);
  for (const key of Object.keys(event)) assert.ok(allowedKeys.has(key), `unexpected key ${key}`);
  if (sqlOperations.has(event.operation)) {
    assert.match(String(event.sqlDigest), /^[a-f0-9]{64}$/);
  } else {
    assert.equal(event.sqlDigest, undefined);
  }
  if (event.outcome === 'failed') {
    assert.match(String(event.errorCode), /^[A-Za-z0-9_-]{1,64}$/);
  } else {
    assert.equal(event.errorCode, undefined);
  }
}

function collectingObserver(events: SqliteDiagnosticEvent[]): SqliteObserver {
  return (event) => events.push(event);
}

/** node:sqlite returns null-prototype rows; compare values on plain copies. */
function plain(row: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  return row === undefined ? undefined : { ...row };
}

function plainRows(rows: Array<Record<string, unknown>>): Array<Record<string, unknown>> {
  return rows.map((row) => ({ ...row }));
}

test('adapter connection CRUD, transaction rollback and close on a real file', () => {
  const dir = freshDir('kyrbis-sqlite-driver-');
  const db = openNodeSqlite(join(dir, 'driver.sqlite'));
  // The wrapper must be an adapter object, not the raw native connection.
  assert.equal(Object.getPrototypeOf(db), Object.prototype);
  db.exec('CREATE TABLE items (id INTEGER PRIMARY KEY, label TEXT NOT NULL)');
  const insert = db.prepare('INSERT INTO items (label) VALUES (?)');
  const inserted = insert.run('alpha');
  assert.equal(inserted.changes, 1);
  assert.equal(Number(inserted.lastInsertRowid), 1);
  insert.run('beta');
  const row = db.prepare('SELECT id, label FROM items WHERE label = ? LIMIT 1').get('alpha');
  assert.deepEqual(plain(row), { id: 1, label: 'alpha' });
  const rows = db.prepare('SELECT label FROM items ORDER BY id LIMIT 10').all();
  assert.deepEqual(plainRows(rows), [{ label: 'alpha' }, { label: 'beta' }]);
  const updated = db.prepare('UPDATE items SET label = ? WHERE label = ?').run('gamma', 'beta');
  assert.equal(updated.changes, 1);
  const deleted = db.prepare('DELETE FROM items WHERE label = ?').run('alpha');
  assert.equal(deleted.changes, 1);
  assert.deepEqual(plainRows(db.prepare('SELECT label FROM items ORDER BY id LIMIT 10').all()), [
    { label: 'gamma' },
  ]);

  assert.throws(
    () =>
      withImmediateTransaction(db, () => {
        db.prepare('INSERT INTO items (label) VALUES (?)').run('rolled-back');
        throw new Error('boom');
      }),
    /boom/,
  );
  assert.deepEqual(plainRows(db.prepare('SELECT label FROM items ORDER BY id LIMIT 10').all()), [
    { label: 'gamma' },
  ]);
  withImmediateTransaction(db, () => {
    db.prepare('INSERT INTO items (label) VALUES (?)').run('committed');
  });
  assert.equal(
    (db.prepare('SELECT COUNT(*) AS total FROM items').get() as { total: number }).total,
    2,
  );
  db.close();
  assert.throws(() => db.exec('SELECT 1'));
});

test('storage open/create accept an observer and emit sanitized lifecycle events', () => {
  const dir = freshDir('kyrbis-sqlite-observer-');
  const events: SqliteDiagnosticEvent[] = [];
  const observer = collectingObserver(events);
  const secretValue = 'secret-binding-value-8f2c';
  const insertSql = 'INSERT INTO storage_settings (key, value) VALUES (?, ?)';
  const selectSql = 'SELECT value FROM storage_settings WHERE key = ? LIMIT 1';

  const created = createStorageDb(dir, { observer });
  created.prepare(insertSql).run('probe-key', secretValue);
  const got = created.prepare(selectSql).get('probe-key');
  assert.deepEqual(plain(got), { value: secretValue });
  const all = created.prepare('SELECT key FROM storage_settings ORDER BY key LIMIT 10').all();
  assert.deepEqual(plainRows(all), [{ key: 'probe-key' }]);
  created.close();

  const reopened = openStorageDb(dir, { readOnly: true, observer });
  assert.deepEqual(plain(reopened.prepare(selectSql).get('probe-key')), { value: secretValue });
  reopened.close();

  const operations = new Set<string>(events.map((event) => event.operation));
  for (const expected of ['open', 'exec', 'prepare', 'run', 'get', 'all', 'close']) {
    assert.ok(operations.has(expected), `missing observed operation ${expected}`);
  }
  for (const event of events) assertEventShape(event);

  // sqlDigest is deterministic and equals the sha256 of the exact SQL text.
  const insertEvents = events.filter(
    (event) => event.operation === 'run' && event.sqlDigest === sha256(insertSql),
  );
  assert.equal(insertEvents.length, 1);
  const insertEvent = insertEvents[0];
  assert.ok(insertEvent);
  assert.equal(insertEvent.outcome, 'completed');
  assert.equal(insertEvent.changes, 1);
  const selectEvents = events.filter(
    (event) => event.operation === 'get' && event.sqlDigest === sha256(selectSql),
  );
  assert.equal(selectEvents.length, 2);
  const allEvents = events.filter((event) => event.operation === 'all');
  assert.ok(allEvents.some((event) => event.rowCount === 1));

  // No SQL text, bound values, table names or absolute paths anywhere in the
  // event graph (JSON serialization covers nested values too).
  const serialized = JSON.stringify(events);
  for (const forbidden of [
    secretValue,
    'probe-key',
    'INSERT INTO',
    'SELECT',
    'storage_settings',
    'PRAGMA',
    dir,
  ]) {
    assert.ok(!serialized.includes(forbidden), `event payload leaked ${forbidden}`);
  }
});

test('failed operations emit failed events with a safe errorCode only', () => {
  const dir = freshDir('kyrbis-sqlite-failed-');
  const events: SqliteDiagnosticEvent[] = [];
  const observer = collectingObserver(events);
  const db = createStorageDb(dir, { observer });
  const insertSql = 'INSERT INTO storage_settings (key, value) VALUES (?, ?)';
  db.prepare(insertSql).run('dup-key', 'first');
  assert.throws(() => db.prepare(insertSql).run('dup-key', 'second'));
  assert.throws(() => db.prepare('SELECT nope FROM missing_table LIMIT 1'));
  assert.throws(() => db.exec('THIS IS NOT SQL'));
  db.close();
  assert.throws(() => openNodeSqlite(join(dir, 'absent.sqlite'), { readOnly: true, observer }));

  const failed = events.filter((event) => event.outcome === 'failed');
  const failedOps = new Set<string>(failed.map((event) => event.operation));
  for (const expected of ['run', 'prepare', 'exec', 'open']) {
    assert.ok(failedOps.has(expected), `missing failed event for ${expected}`);
  }
  for (const event of failed) {
    assertEventShape(event);
    assert.equal(event.errorCode, 'ERR_SQLITE_ERROR');
  }
  const serialized = JSON.stringify(failed);
  assert.ok(!serialized.includes('dup-key'));
  assert.ok(!serialized.includes('missing_table'));
  assert.ok(!serialized.includes('message'));
  assert.ok(!serialized.includes(dir));
});

test('a throwing observer never changes successful database writes', () => {
  const dir = freshDir('kyrbis-sqlite-throwing-');
  const throwing: SqliteObserver = () => {
    throw new Error('observer exploded');
  };
  const created = createStorageDb(dir, { observer: throwing });
  created.prepare('INSERT INTO storage_settings (key, value) VALUES (?, ?)').run('k', 'v');
  created.close();

  const adapter = openNodeSqlite(join(dir, 'adapter.sqlite'), { observer: throwing });
  adapter.exec('CREATE TABLE t (x INTEGER NOT NULL)');
  assert.equal(adapter.prepare('INSERT INTO t (x) VALUES (?)').run(7).changes, 1);
  assert.deepEqual(plain(adapter.prepare('SELECT x FROM t LIMIT 1').get()), { x: 7 });
  assert.deepEqual(plainRows(adapter.prepare('SELECT x FROM t LIMIT 1').all()), [{ x: 7 }]);
  adapter.close();

  const verify = openStorageDb(dir);
  assert.deepEqual(
    plain(verify.prepare('SELECT value FROM storage_settings WHERE key = ? LIMIT 1').get('k')),
    { value: 'v' },
  );
  verify.close();
  const verifyAdapter = openNodeSqlite(join(dir, 'adapter.sqlite'));
  assert.deepEqual(plain(verifyAdapter.prepare('SELECT x FROM t LIMIT 1').get()), { x: 7 });
  verifyAdapter.close();
});

test('diagnostics subscriptions receive connection and statement events on the right channels', () => {
  const dir = freshDir('kyrbis-sqlite-channel-');
  const connectionEvents: SqliteDiagnosticEvent[] = [];
  const statementEvents: SqliteDiagnosticEvent[] = [];
  const unsubscribeConnection = subscribeSqliteDiagnostics(sqliteConnectionChannelName, (event) =>
    connectionEvents.push(event),
  );
  const unsubscribeStatement = subscribeSqliteDiagnostics(sqliteStatementChannelName, (event) =>
    statementEvents.push(event),
  );
  try {
    const db: SqliteConnection = openNodeSqlite(join(dir, 'channel.sqlite'));
    db.exec('CREATE TABLE t (x INTEGER)');
    db.prepare('INSERT INTO t (x) VALUES (?)').run(1);
    db.prepare('SELECT x FROM t LIMIT 1').get();
    db.prepare('SELECT x FROM t LIMIT 1').all();
    db.close();
  } finally {
    unsubscribeConnection();
    unsubscribeStatement();
  }
  // Classification is verified per channel: connection lifecycle vs statement work.
  const connectionOps = [...new Set(connectionEvents.map((event) => event.operation))].sort();
  const statementOps = [...new Set(statementEvents.map((event) => event.operation))].sort();
  assert.deepEqual(connectionOps, ['close', 'exec', 'open']);
  assert.deepEqual(statementOps, ['all', 'get', 'prepare', 'run']);
  const seen = [...connectionEvents, ...statementEvents];
  for (const event of seen) assertEventShape(event);
  assert.ok(seen.every((event) => event.outcome === 'completed'));
});

test('without subscribers or observer the driver stays silent and writes no extra files', () => {
  const dir = freshDir('kyrbis-sqlite-silent-');
  const stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  const stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  try {
    const db = openNodeSqlite(join(dir, 'plain.sqlite'));
    db.exec('CREATE TABLE t (x INTEGER)');
    db.prepare('INSERT INTO t (x) VALUES (?)').run(1);
    db.prepare('SELECT x FROM t LIMIT 1').get();
    db.prepare('SELECT x FROM t LIMIT 1').all();
    db.close();
  } finally {
    stdoutSpy.mockRestore();
    stderrSpy.mockRestore();
  }
  assert.equal(stdoutSpy.mock.calls.length, 0, 'driver wrote to stdout');
  assert.equal(stderrSpy.mock.calls.length, 0, 'driver wrote to stderr');
  const unexpected = readdirSync(dir).filter(
    (name) => !/^plain\.sqlite(?:-wal|-shm|-journal)?$/.test(name),
  );
  assert.deepEqual(unexpected, [], 'driver created unexpected files');
});

/**
 * Real child-process negative: a throwing diagnostics subscriber must not crash
 * the process nor lose committed writes. The child runs the real driver through
 * `node --import tsx`, registers a throwing subscriber, writes and closes; the
 * parent then reopens the file and reads the committed value.
 */
test('a throwing diagnostics subscriber cannot crash a real child process or lose committed writes', () => {
  const dir = freshDir('kyrbis-sqlite-child-');
  const dbPath = join(dir, 'child.sqlite');
  const scriptPath = join(dir, 'child.mts');
  const driverDir = fileURLToPath(new URL('../lib/memory/storage/driver/', import.meta.url));
  const script = [
    `import { openNodeSqlite } from ${JSON.stringify(`${driverDir}node-sqlite.ts`)};`,
    `import { subscribeSqliteDiagnostics, sqliteConnectionChannelName, sqliteStatementChannelName } from ${JSON.stringify(`${driverDir}diagnostics.ts`)};`,
    "subscribeSqliteDiagnostics(sqliteConnectionChannelName, () => { throw new Error('subscriber exploded'); });",
    "subscribeSqliteDiagnostics(sqliteStatementChannelName, () => { throw new Error('subscriber exploded'); });",
    `const db = openNodeSqlite(${JSON.stringify(dbPath)});`,
    "db.exec('CREATE TABLE t (x INTEGER)');",
    "db.prepare('INSERT INTO t (x) VALUES (?)').run(42);",
    'db.close();',
  ].join('\n');
  writeFileSync(scriptPath, script);
  const result = spawnSync(process.execPath, ['--import', 'tsx', scriptPath], {
    cwd: packageRoot,
    encoding: 'utf8',
    timeout: 120_000,
  });
  assert.equal(result.status, 0, `child process crashed:\n${result.stderr}`);
  const verify = openNodeSqlite(dbPath);
  assert.deepEqual(plain(verify.prepare('SELECT x FROM t LIMIT 1').get()), { x: 42 });
  verify.close();
});

test('a throwing registered listener is isolated from peers, the observer and the database', () => {
  const dir = freshDir('kyrbis-sqlite-listener-');
  const peerEvents: SqliteDiagnosticEvent[] = [];
  const observerEvents: SqliteDiagnosticEvent[] = [];
  const unsubscribeThrowing = subscribeSqliteDiagnostics(sqliteStatementChannelName, () => {
    throw new Error('listener exploded');
  });
  const unsubscribePeer = subscribeSqliteDiagnostics(sqliteStatementChannelName, (event) =>
    peerEvents.push(event),
  );
  try {
    const db = openNodeSqlite(join(dir, 'listener.sqlite'), {
      observer: (event) => observerEvents.push(event),
    });
    db.exec('CREATE TABLE t (x INTEGER)');
    assert.equal(db.prepare('INSERT INTO t (x) VALUES (?)').run(7).changes, 1);
    assert.deepEqual(plain(db.prepare('SELECT x FROM t LIMIT 1').get()), { x: 7 });
    db.close();
  } finally {
    unsubscribeThrowing();
    unsubscribePeer();
  }
  // The peer listener and the observer still receive events despite the throwing peer.
  assert.ok(peerEvents.some((event) => event.operation === 'run'));
  assert.ok(observerEvents.some((event) => event.operation === 'run'));
  const verify = openNodeSqlite(join(dir, 'listener.sqlite'));
  assert.deepEqual(plain(verify.prepare('SELECT x FROM t LIMIT 1').get()), { x: 7 });
  verify.close();
});

test('stale disposers and duplicate listeners never cancel a later registration', () => {
  let deliveries = 0;
  const listener = () => {
    deliveries += 1;
  };
  const first = subscribeSqliteDiagnostics(sqliteConnectionChannelName, listener);
  first();
  const second = subscribeSqliteDiagnostics(sqliteConnectionChannelName, listener);
  first();
  const dir = freshDir('kyrbis-sqlite-disposer-');
  const db = openNodeSqlite(join(dir, 'listener.sqlite'));
  db.close();
  assert.ok(deliveries > 0, 'stale disposer removed the active registration');

  second();
  const beforeDuplicateRegistrations = deliveries;
  const third = subscribeSqliteDiagnostics(sqliteConnectionChannelName, listener);
  const fourth = subscribeSqliteDiagnostics(sqliteConnectionChannelName, listener);
  third();
  const reopened = openNodeSqlite(join(dir, 'listener.sqlite'));
  reopened.close();
  fourth();
  assert.ok(
    deliveries > beforeDuplicateRegistrations,
    'duplicate registration was not independent',
  );
});

test('the fast-path passes the action result and the original exception straight through', () => {
  const sentinel = new Error('action exploded');
  const isSentinel = (error: unknown): boolean => error === sentinel;
  // No listener and no observer: result and error pass through untouched.
  assert.equal(
    withSqliteDiagnostics('run', 'SELECT 1', undefined, () => 42),
    42,
  );
  assert.throws(
    () =>
      withSqliteDiagnostics('run', 'SELECT 1', undefined, () => {
        throw sentinel;
      }),
    isSentinel,
  );
  // With a listener the same error still propagates unchanged and a failed event is emitted.
  const events: SqliteDiagnosticEvent[] = [];
  const unsubscribe = subscribeSqliteDiagnostics(sqliteStatementChannelName, (event) =>
    events.push(event),
  );
  try {
    assert.throws(
      () =>
        withSqliteDiagnostics('run', 'SELECT 1', undefined, () => {
          throw sentinel;
        }),
      isSentinel,
    );
  } finally {
    unsubscribe();
  }
  assert.ok(events.some((event) => event.outcome === 'failed'));
});
