import assert from 'node:assert/strict';
import { test } from 'vitest';
import { writeGlobalShared } from '../lib/memory/shared/global-shared-writer.js';
import {
  assertDisclosurePolicy,
  filterByRelevance,
  queryDocumentRows,
  rankDocumentRows,
  storageCacheKey,
} from '../lib/memory/storage/storage-query.js';
import { withStorageTransaction } from '../lib/memory/storage/storage-transaction.js';
import { writeValidatedDocument } from '../lib/memory/storage/write-validated.js';
import { capturedIo } from './helpers/harness.js';
import { type StorageFixture, storageFixture, testDocument } from './helpers/memory-storage.js';

function write(fixture: StorageFixture, input: ReturnType<typeof testDocument>) {
  return withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db, now }) =>
    writeValidatedDocument(root, db, input, { now }),
  );
}

function query(fixture: StorageFixture, options: Parameters<typeof queryDocumentRows>[1]) {
  return withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ db }) =>
    queryDocumentRows(db, options),
  );
}

test('cross-project containment: a project query never sees another project or global rows', () => {
  const a = storageFixture();
  const b = storageFixture();
  write(a, testDocument(a.namespace, { title: 'Project A finding' }));
  write(b, testDocument(b.namespace, { title: 'Project B finding' }));
  const rowsA = query(a, { namespaces: [a.namespace] });
  assert.deepEqual(
    rowsA.map((row) => row.title),
    ['Project A finding'],
  );
  const rowsB = query(b, { namespaces: [b.namespace] });
  assert.deepEqual(
    rowsB.map((row) => row.title),
    ['Project B finding'],
  );
  // Even an explicit cross-namespace authorization set only returns rows that
  // physically exist in this root's DB; project B rows are in another SQLite.
  const cross = query(a, { namespaces: [a.namespace, b.namespace] });
  assert.deepEqual(
    cross.map((row) => row.title),
    ['Project A finding'],
  );
});

test('explicit empty authorization sets return no candidates', () => {
  const fixture = storageFixture();
  write(fixture, testDocument(fixture.namespace));
  assert.deepEqual(query(fixture, { namespaces: [] }), []);
  assert.deepEqual(query(fixture, { namespaces: [fixture.namespace], disclosures: [] }), []);
});

test('disclosure filters apply in SQL before ranking; shared only from global:shared', () => {
  const fixture = storageFixture();
  write(fixture, testDocument(fixture.namespace, { status: 'active', title: 'active project' }));
  write(fixture, testDocument(fixture.namespace, { status: 'blocked', title: 'blocked project' }));
  // A self-reported `shared` disclosure on a project row is never returned.
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ db, now }) => {
    const spoofed = testDocument(fixture.namespace, {
      disclosure: 'shared',
      title: 'spoofed shared',
    });
    writeValidatedDocument(
      fixture.memoryRoot,
      db,
      { ...spoofed, metadata: { ...spoofed.metadata, disclosure: 'project' } },
      { now },
    );
    db.prepare('UPDATE memory_documents SET disclosure = ? WHERE title = ?').run(
      'shared',
      'spoofed shared',
    );
  });
  const rows = query(fixture, {
    namespaces: [fixture.namespace],
    disclosures: ['project', 'shared'],
  });
  assert.deepEqual(rows.map((row) => row.title).sort(), ['active project', 'blocked project']);
  const ranked = rankDocumentRows(rows);
  assert.equal(ranked[0]?.title, 'blocked project');
  const projectOnly = query(fixture, { namespaces: [fixture.namespace], disclosures: ['project'] });
  assert.equal(projectOnly.length, 2);
});

test('legal global shared writer produces shared rows routed by the global Core', () => {
  const fixture = storageFixture();
  const result = writeGlobalShared(
    fixture.runtime,
    {
      kind: 'finding',
      title: 'Shared lesson',
      conclusion: 'Use the bounded query path.',
      rationale: 'Unbounded scans exhaust budgets.',
      application: 'Always add LIMIT.',
      evidence: ['Measured on the fixture store.'],
      sourceRefs: ['file:packages/krx/src/lib/memory/storage/storage-query.ts'],
      sourceProject: 'harnessmith',
      relevance: { paths: ['packages/krx/src'], workstreams: [], sessions: [] },
    },
    capturedIo(),
  );
  assert.equal(result.namespace, 'global:shared');
  assert.equal(result.disclosure, 'shared');
  const rows = withStorageTransaction(fixture.runtime, 'global', ({ db }) =>
    queryDocumentRows(db, { namespaces: ['global:shared'], disclosures: ['shared'] }),
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.source_project, 'harnessmith');
  const core = withStorageTransaction(
    fixture.runtime,
    'global',
    ({ db }) =>
      db.prepare('SELECT section, reference FROM core_entries ORDER BY rank').all() as Array<{
        section: string;
        reference: string;
      }>,
  );
  assert.ok(core.some((entry) => entry.section === 'Shared Findings'));
});

test('disclosure policy rejects self-promotion and unauthorized deny', () => {
  const fixture = storageFixture();
  assert.throws(
    () => assertDisclosurePolicy(fixture.namespace, 'shared', 'project'),
    /explicit global shared writer/,
  );
  assert.throws(
    () => assertDisclosurePolicy('global', 'shared', 'global-personal'),
    /explicit global shared writer/,
  );
  assert.throws(
    () => assertDisclosurePolicy('global:shared', 'project', 'project'),
    /explicit global shared writer/,
  );
  assert.throws(
    () => assertDisclosurePolicy(fixture.namespace, 'deny', 'project'),
    /explicit user or CI policy/,
  );
  assert.doesNotThrow(() =>
    assertDisclosurePolicy(fixture.namespace, 'deny', 'project', { explicitDenyPolicy: true }),
  );
  assert.doesNotThrow(() => assertDisclosurePolicy('global:shared', 'shared', 'global-shared'));
  assert.throws(
    () => write(fixture, testDocument(fixture.namespace, { disclosure: 'shared' })),
    /shared disclosure requires the explicit global shared writer/,
  );
});

test('relevance filters automatic injection but not explicit namespace reads', () => {
  const fixture = storageFixture();
  write(
    fixture,
    testDocument(fixture.namespace, {
      title: 'path scoped',
      relevance: { paths: ['packages/krx/src'], workstreams: [], sessions: [] },
    }),
  );
  write(
    fixture,
    testDocument(fixture.namespace, {
      title: 'workstream scoped',
      relevance: { paths: [], workstreams: ['task-alpha'], sessions: [] },
    }),
  );
  write(
    fixture,
    testDocument(fixture.namespace, {
      title: 'session scoped',
      relevance: { paths: [], workstreams: [], sessions: ['ses-1'] },
    }),
  );
  write(fixture, testDocument(fixture.namespace, { title: 'unrestricted' }));
  const rows = query(fixture, { namespaces: [fixture.namespace] });
  assert.equal(rows.length, 4);

  const matched = filterByRelevance(rows, {
    paths: ['packages/krx/src/lib'],
    workstreams: ['task-alpha'],
  });
  assert.deepEqual(matched.map((row) => row.title).sort(), [
    'path scoped',
    'unrestricted',
    'workstream scoped',
  ]);
  const sessionMatched = filterByRelevance(rows, { sessions: ['ses-1'] });
  assert.deepEqual(sessionMatched.map((row) => row.title).sort(), [
    'session scoped',
    'unrestricted',
  ]);
  const none = filterByRelevance(rows, {
    paths: ['elsewhere'],
    workstreams: ['other'],
    sessions: ['x'],
  });
  assert.deepEqual(
    none.map((row) => row.title),
    ['unrestricted'],
  );
});

test('cache keys isolate namespace, root kind, disclosure and relevance policy', () => {
  const base = {
    rootKind: 'project' as const,
    namespaces: ['project:prj_01234567-89ab-cdef-0123-456789abcdef'],
    disclosures: ['project'],
    relevancePolicy: 'inject-match',
    indexPolicy: 'auto',
  };
  const key = storageCacheKey(base);
  assert.equal(key, storageCacheKey({ ...base, namespaces: [...base.namespaces].reverse() }));
  assert.notEqual(key, storageCacheKey({ ...base, rootKind: 'global' }));
  assert.notEqual(key, storageCacheKey({ ...base, disclosures: ['project', 'shared'] }));
  assert.notEqual(key, storageCacheKey({ ...base, relevancePolicy: 'explicit-only' }));
  assert.notEqual(key, storageCacheKey({ ...base, indexPolicy: 'fulltext' }));
  assert.notEqual(
    key,
    storageCacheKey({ ...base, namespaces: ['project:prj_ffffffff-89ab-cdef-0123-456789abcdef'] }),
  );
});
