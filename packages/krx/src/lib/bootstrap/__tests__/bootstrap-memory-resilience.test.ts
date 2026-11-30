import assert from 'node:assert/strict';
import { test, vi } from 'vitest';
import { storageFixture, testDocument } from '../../../__tests__/helpers/memory-storage.js';
import { projectMemorySnapshot } from '../../memory/project/project-memory-snapshot.js';
import { withStorageTransaction } from '../../memory/storage/storage-transaction.js';
import { writeValidatedDocument } from '../../memory/storage/write/write-validated.js';
import { projectSnapshot } from '../../workspace/project-snapshot.js';
import { readBootstrapMemory } from '../bootstrap-memory.js';

/**
 * Every failure after the managed DB is opened must be classified inside the
 * read (invalid vs inconclusive), never escape as an unhandled exception, and
 * the connection must still be closed.
 */

const injection = vi.hoisted(() => ({ failCountQuery: false }));

vi.mock('../../memory/storage/driver/node-sqlite.js', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../memory/storage/driver/node-sqlite.js')>();
  return {
    ...actual,
    openNodeSqlite: (
      path: string,
      options?: Parameters<typeof actual.openNodeSqlite>[1],
    ): ReturnType<typeof actual.openNodeSqlite> => {
      const db = actual.openNodeSqlite(path, options);
      return {
        ...db,
        prepare(sql: string) {
          const statement = db.prepare(sql);
          if (
            injection.failCountQuery &&
            /SELECT COUNT\(\*\) AS total FROM memory_documents/i.test(sql)
          ) {
            return {
              ...statement,
              get: () => {
                throw new Error('database is locked');
              },
            };
          }
          return statement;
        },
      };
    },
  };
});

function snapshotOf(fixture: ReturnType<typeof storageFixture>) {
  return projectSnapshot(fixture.projectRoot, {
    runtime: fixture.runtime,
    memorySnapshot: projectMemorySnapshot,
  });
}

test('a supported-version DB missing memory_documents is classified invalid, not thrown', () => {
  const fixture = storageFixture();
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db, now }) => {
    writeValidatedDocument(root, db, testDocument(fixture.namespace), { now });
    // Simulate structural damage while the schema version stays supported:
    // remove referencing projection rows, then drop the canonical table.
    db.exec('DELETE FROM core_entries');
    db.exec('DELETE FROM memory_sources');
    db.exec('DROP TABLE memory_documents');
  });
  const reasons: string[] = [];
  const read = readBootstrapMemory(fixture.runtime, snapshotOf(fixture), reasons);
  assert.equal(read.state, 'invalid');
  assert.deepEqual(read.metadata, []);
  assert.equal(read.core, null);
  assert.ok(reasons.some((reason) => /no such table/i.test(reason)));
});

test('a transient mid-read failure is classified inconclusive, not thrown', () => {
  const fixture = storageFixture();
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db, now }) => {
    writeValidatedDocument(root, db, testDocument(fixture.namespace), { now });
  });
  injection.failCountQuery = true;
  try {
    const reasons: string[] = [];
    const read = readBootstrapMemory(fixture.runtime, snapshotOf(fixture), reasons);
    assert.equal(read.state, 'inconclusive');
    assert.deepEqual(read.metadata, []);
    assert.ok(reasons.some((reason) => /inconclusive/i.test(reason)));
  } finally {
    injection.failCountQuery = false;
  }
});
