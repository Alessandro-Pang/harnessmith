import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, test } from 'vitest';
import { capturedIo, harnessRuntime } from '../../../__tests__/helpers/harness.js';
import {
  type StorageFixture,
  storageFixture,
  testDocument,
} from '../../../__tests__/helpers/memory-storage.js';
import { writeGlobalShared } from '../../memory/shared/global-shared-writer.js';
import { StorageFailureError } from '../../memory/storage/storage-errors.js';
import { withStorageTransaction } from '../../memory/storage/storage-transaction.js';
import { writeValidatedDocument } from '../../memory/storage/write/write-validated.js';
import { verifyDocumentSources } from '../../memory/verification/source-reverify.js';
import { readVerificationRecord } from '../../memory/verification/verification-store.js';
import { memorySearchCacheKey, memorySearchIndexPath } from '../memory/memory-search-contract.js';
import { searchMemoryStorage } from '../memory-search.js';

function writeDoc(fixture: StorageFixture, overrides = {}, body?: string): string {
  const input = testDocument(fixture.namespace, overrides, body);
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db, now }) =>
    writeValidatedDocument(root, db, input, { now }),
  );
  return input.metadata.memoryId;
}

function projectKey(fixture: StorageFixture, overrides = {}): string {
  return memorySearchCacheKey({
    rootKind: 'project',
    namespaces: [fixture.namespace],
    disclosures: ['project', 'shared'],
    relevancePolicy: 'auto-inject',
    ...overrides,
  });
}

function verify(fixture: StorageFixture, memoryId: string): void {
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db, scope, now }) =>
    verifyDocumentSources(
      {
        stateRoot: fixture.runtime.stateRoot,
        root,
        db,
        memoryId,
        namespace: scope.namespace,
        identity: {
          projectId: scope.context.projectId,
          workspaceId: scope.context.workspaceId,
        },
        projectRoot: fixture.projectRoot,
        record: readVerificationRecord(fixture.runtime.stateRoot, scope.namespace, memoryId),
      },
      now,
    ),
  );
}

test('disclosure filters candidates before ranking in every mode', () => {
  const fixture = storageFixture();
  writeDoc(
    fixture,
    { title: 'active project', status: 'active' },
    '# Active\n\ndisclosuremarker\n',
  );
  writeDoc(
    fixture,
    { title: 'blocked project', status: 'blocked' },
    '# Blocked\n\ndisclosuremarker\n',
  );
  // A deny row is never a candidate, even for an explicit in-namespace search.
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db, now }) => {
    const input = testDocument(fixture.namespace, { disclosure: 'deny', title: 'denied' });
    writeValidatedDocument(
      root,
      db,
      { ...input, body: '# Denied\n\ndisclosuremarker\n', explicitDenyPolicy: true },
      { now },
    );
    const spoofed = testDocument(fixture.namespace, { title: 'spoofed shared' });
    writeValidatedDocument(root, db, { ...spoofed, body: '# Spoofed\n\nspoofedmarker\n' }, { now });
    db.prepare('UPDATE memory_documents SET disclosure = ? WHERE title = ?').run(
      'shared',
      'spoofed shared',
    );
  });
  searchMemoryStorage(fixture.runtime, fixture.projectRoot, 'disclosuremarker', {
    refreshIndex: true,
  });
  for (const mode of ['scan', 'auto', 'fulltext'] as const) {
    const report = searchMemoryStorage(fixture.runtime, fixture.projectRoot, 'disclosuremarker', {
      mode,
    });
    assert.equal(report.candidates, 2, `mode ${mode}`);
    assert.equal(report.matches.length, 2, `mode ${mode}`);
    assert.ok(report.matches.every((match) => match.text.includes('disclosuremarker')));
    const spoofed = searchMemoryStorage(fixture.runtime, fixture.projectRoot, 'spoofedmarker', {
      mode,
    });
    assert.equal(spoofed.matches.length, 0, `mode ${mode}`);
  }
  const empty = searchMemoryStorage(fixture.runtime, fixture.projectRoot, 'disclosuremarker', {
    disclosures: [],
  });
  assert.equal(empty.candidates, 0);
  assert.equal(empty.matches.length, 0);
  const projectOnly = searchMemoryStorage(
    fixture.runtime,
    fixture.projectRoot,
    'disclosuremarker',
    {
      disclosures: ['project'],
    },
  );
  assert.equal(projectOnly.candidates, 2);
});

test('project search never sees another project or global shared rows in any mode', () => {
  const a = storageFixture();
  const b = storageFixture();
  writeDoc(a, {}, '# A\n\nisolationmarker\n');
  writeDoc(b, {}, '# B\n\nisolationmarker\n');
  writeGlobalShared(
    a.runtime,
    {
      kind: 'finding',
      title: 'Shared isolation',
      conclusion: 'isolationmarker shared conclusion',
      rationale: 'rationale',
      application: 'application',
      evidence: ['fixture'],
      sourceRefs: ['session:shared'],
      sourceProject: 'fixture',
    },
    capturedIo(),
  );
  for (const mode of ['scan', 'auto', 'fulltext'] as const) {
    if (mode === 'fulltext') {
      searchMemoryStorage(a.runtime, a.projectRoot, 'isolationmarker', { refreshIndex: true });
      searchMemoryStorage(a.runtime, 'global', 'isolationmarker', { refreshIndex: true });
    }
    const project = searchMemoryStorage(a.runtime, a.projectRoot, 'isolationmarker', { mode });
    assert.equal(project.matches.length, 1, `mode ${mode}`);
    assert.equal(project.matches[0]?.namespace, a.namespace);
    const global = searchMemoryStorage(a.runtime, 'global', 'isolationmarker', { mode });
    assert.equal(global.matches.length, 1, `mode ${mode}`);
    assert.equal(global.matches[0]?.namespace, 'global:shared');
  }
});

test('relevance filters automatic injection but never explicit search results', () => {
  const fixture = storageFixture();
  const scoped = writeDoc(
    fixture,
    { relevance: { paths: ['packages/krx/src'], workstreams: [], sessions: [] } },
    '# Scoped\n\nrelevancemarker\n',
  );
  const unrestricted = writeDoc(fixture, {}, '# Open\n\nrelevancemarker\n');
  const report = searchMemoryStorage(fixture.runtime, fixture.projectRoot, 'relevancemarker', {
    relevance: { paths: ['elsewhere'] },
  });
  assert.equal(report.matches.length, 2);
  assert.deepEqual(report.injectableMemoryIds, [unrestricted]);
  assert.ok(
    report.matches.every((match) => match.injectable === (match.memoryId === unrestricted)),
  );
  const matched = searchMemoryStorage(fixture.runtime, fixture.projectRoot, 'relevancemarker', {
    relevance: { paths: ['packages/krx/src/lib'] },
  });
  assert.deepEqual(matched.injectableMemoryIds.sort(), [scoped, unrestricted].sort());
  const explicitOnly = searchMemoryStorage(
    fixture.runtime,
    fixture.projectRoot,
    'relevancemarker',
    {
      relevancePolicy: 'explicit-only',
      relevance: { paths: ['packages/krx/src'] },
    },
  );
  assert.deepEqual(explicitOnly.injectableMemoryIds, []);
  assert.equal(explicitOnly.matches.length, 2);
});

test('auto/fulltext/scan share mode semantics for missing, ready and strict indexes', () => {
  const fixture = storageFixture();
  writeDoc(fixture, {}, '# Guide\n\nmodemarker\n');
  const auto = searchMemoryStorage(fixture.runtime, fixture.projectRoot, 'modemarker');
  assert.equal(auto.retrieval.usedMode, 'scan');
  assert.equal(auto.retrieval.indexStatus, 'missing');
  assert.equal(auto.matches.length, 1);
  assert.throws(
    () =>
      searchMemoryStorage(fixture.runtime, fixture.projectRoot, 'modemarker', { mode: 'fulltext' }),
    /index is missing.*refresh-index/i,
  );
  const refreshed = searchMemoryStorage(fixture.runtime, fixture.projectRoot, 'modemarker', {
    refreshIndex: true,
  });
  assert.equal(refreshed.retrieval.usedMode, 'fulltext');
  assert.equal(refreshed.retrieval.indexStatus, 'refreshed');
  const ready = searchMemoryStorage(fixture.runtime, fixture.projectRoot, 'modemarker', {
    mode: 'fulltext',
  });
  assert.equal(ready.retrieval.indexStatus, 'ready');
  assert.equal(ready.matches.length, 1);
  assert.throws(
    () =>
      searchMemoryStorage(fixture.runtime, fixture.projectRoot, 'modemarker', {
        mode: 'scan',
        refreshIndex: true,
      }),
    /cannot be combined/i,
  );
  const scan = searchMemoryStorage(fixture.runtime, fixture.projectRoot, 'modemarker', {
    mode: 'scan',
  });
  assert.equal(scan.retrieval.indexStatus, 'not-requested');
});

test('cache and index keys isolate namespace, root kind, disclosure, relevance and index policy', () => {
  const fixture = storageFixture();
  const base = {
    rootKind: 'project' as const,
    namespaces: [fixture.namespace],
    disclosures: ['project', 'shared'] as const,
    relevancePolicy: 'auto-inject' as const,
  };
  const key = memorySearchCacheKey(base);
  assert.notEqual(key, memorySearchCacheKey({ ...base, rootKind: 'global' }));
  assert.notEqual(key, memorySearchCacheKey({ ...base, disclosures: ['project'] }));
  assert.notEqual(key, memorySearchCacheKey({ ...base, relevancePolicy: 'explicit-only' }));
  assert.notEqual(key, memorySearchCacheKey({ ...base, indexPolicy: 'other-policy' }));
  assert.notEqual(
    key,
    memorySearchCacheKey({
      ...base,
      namespaces: ['project:prj_ffffffff-89ab-cdef-0123-456789abcdef'],
    }),
  );
  const memoryId = writeDoc(fixture, {}, '# Identity\n\nidentitymarker\n');
  searchMemoryStorage(fixture.runtime, fixture.projectRoot, 'identitymarker', {
    refreshIndex: true,
  });
  const path = memorySearchIndexPath(fixture.runtime, key);
  const snapshot = JSON.parse(readFileSync(path, 'utf8')) as {
    cacheKey: string;
    rows: Array<{ memoryId: string; namespace: string; kind: string }>;
    index: { storedFields: Record<string, Record<string, unknown>> };
  };
  assert.equal(snapshot.cacheKey, key);
  assert.equal(snapshot.rows[0]?.memoryId, memoryId);
  assert.equal(snapshot.rows[0]?.namespace, fixture.namespace);
  assert.equal(snapshot.rows[0]?.kind, 'working');
  const rowKey = `${fixture.namespace}|working|${memoryId}`;
  for (const fields of Object.values(snapshot.index.storedFields)) {
    assert.equal(fields.path, rowKey);
    assert.equal(Object.hasOwn(fields, 'body'), false);
  }
  // A different disclosure policy writes a separate index file.
  searchMemoryStorage(fixture.runtime, fixture.projectRoot, 'identitymarker', {
    refreshIndex: true,
    disclosures: ['project'],
  });
  const otherPath = memorySearchIndexPath(
    fixture.runtime,
    projectKey(fixture, { disclosures: ['project'] }),
  );
  assert.notEqual(otherPath, path);
});

test('corrupt indexes fall back in auto, fail in fulltext and rebuild on refresh', () => {
  const fixture = storageFixture();
  writeDoc(fixture, {}, '# Corrupt\n\ncorruptmarker\n');
  searchMemoryStorage(fixture.runtime, fixture.projectRoot, 'corruptmarker', {
    refreshIndex: true,
  });
  const path = memorySearchIndexPath(fixture.runtime, projectKey(fixture));
  writeFileSync(path, '{broken');
  const auto = searchMemoryStorage(fixture.runtime, fixture.projectRoot, 'corruptmarker');
  assert.equal(auto.retrieval.usedMode, 'scan');
  assert.equal(auto.retrieval.indexStatus, 'corrupt');
  assert.equal(auto.matches.length, 1);
  assert.throws(
    () =>
      searchMemoryStorage(fixture.runtime, fixture.projectRoot, 'corruptmarker', {
        mode: 'fulltext',
      }),
    /index is corrupt/i,
  );
  const rebuilt = searchMemoryStorage(fixture.runtime, fixture.projectRoot, 'corruptmarker', {
    refreshIndex: true,
  });
  assert.equal(rebuilt.retrieval.indexStatus, 'refreshed');
  assert.equal(rebuilt.matches.length, 1);
});

test('body and metadata drift make the index stale without touching verification records', () => {
  const fixture = storageFixture();
  const memoryId = writeDoc(fixture, { sourceRefs: ['session:stale'] }, '# Stale\n\nstalemarker\n');
  verify(fixture, memoryId);
  searchMemoryStorage(fixture.runtime, fixture.projectRoot, 'stalemarker', {
    refreshIndex: true,
  });
  const recordPath = join(
    fixture.runtime.stateRoot,
    'memory-verification',
    `project-${fixture.projectId}`,
    `${memoryId}.json`,
  );
  const recordBefore = readFileSync(recordPath, 'utf8');
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db, now }) => {
    const input = testDocument(fixture.namespace, {
      memoryId,
      title: 'Retitled',
      sourceRefs: ['session:stale'],
      updatedAt: now,
    });
    writeValidatedDocument(root, db, { ...input, expectedRevision: 1 }, { now });
  });
  const auto = searchMemoryStorage(fixture.runtime, fixture.projectRoot, 'stalemarker');
  assert.equal(auto.retrieval.indexStatus, 'stale');
  assert.equal(auto.retrieval.usedMode, 'scan');
  assert.throws(
    () =>
      searchMemoryStorage(fixture.runtime, fixture.projectRoot, 'stalemarker', {
        mode: 'fulltext',
      }),
    /index is stale/i,
  );
  assert.equal(readFileSync(recordPath, 'utf8'), recordBefore);
});

test('unreadable bodies keep the old snapshot and report inconclusive; missing bodies form deletion candidates', () => {
  const fixture = storageFixture();
  const unreadable = writeDoc(fixture, {}, '# Unreadable\n\nunreadablemarker\n');
  const deleted = writeDoc(fixture, {}, '# Deleted\n\ndeletedmarker\n');
  searchMemoryStorage(fixture.runtime, fixture.projectRoot, 'marker', { refreshIndex: true });
  const path = memorySearchIndexPath(fixture.runtime, projectKey(fixture));
  const snapshotBefore = readFileSync(path, 'utf8');
  const unreadableBody = join(
    fixture.memoryRoot,
    'content',
    `project-${fixture.projectId}`,
    `${unreadable}.md`,
  );
  rmSync(unreadableBody);
  mkdirSync(unreadableBody);
  const auto = searchMemoryStorage(fixture.runtime, fixture.projectRoot, 'unreadablemarker');
  assert.equal(auto.retrieval.usedMode, 'scan');
  assert.deepEqual(auto.inconclusive, [{ memoryId: unreadable, reasonCode: 'body-unreadable' }]);
  assert.equal(readFileSync(path, 'utf8'), snapshotBefore);
  assert.throws(
    () =>
      searchMemoryStorage(fixture.runtime, fixture.projectRoot, 'unreadablemarker', {
        refreshIndex: true,
      }),
    /Memory body is unreadable during index refresh/,
  );
  assert.equal(readFileSync(path, 'utf8'), snapshotBefore);

  const deletedBody = join(
    fixture.memoryRoot,
    'content',
    `project-${fixture.projectId}`,
    `${deleted}.md`,
  );
  rmSync(deletedBody);
  const scan = searchMemoryStorage(fixture.runtime, fixture.projectRoot, 'deletedmarker', {
    mode: 'scan',
  });
  assert.deepEqual(scan.deletionCandidates, [
    { memoryId: deleted, bodyPath: `content/project-${fixture.projectId}/${deleted}.md` },
  ]);
  // Confirmed absence never deletes the DB row automatically.
  const row = withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ db }) =>
    db.prepare('SELECT memory_id FROM memory_documents WHERE memory_id = ?').get(deleted),
  );
  assert.ok(row);
});

test('a missing or legacy DB fails closed without frontmatter fallback', () => {
  const fixture = storageFixture();
  writeDoc(fixture, {}, '# DB\n\ndbmarker\n');
  rmSync(join(fixture.memoryRoot, 'metadata.sqlite'));
  assert.throws(
    () => searchMemoryStorage(fixture.runtime, fixture.projectRoot, 'dbmarker'),
    StorageFailureError,
  );
  const legacyRoot = mkdtempLegacy();
  assert.throws(
    () => searchMemoryStorage(legacyRoot.runtime, 'global', 'dbmarker'),
    StorageFailureError,
  );
});

function mkdtempLegacy(): { runtime: ReturnType<typeof harnessRuntime> } {
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-legacy-search-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const runtime = harnessRuntime(root);
  mkdirSync(join(runtime.memoryHome, 'inputs'), { recursive: true });
  writeFileSync(join(runtime.memoryHome, 'README.md'), '# Legacy\n');
  writeFileSync(join(runtime.memoryHome, 'core.md'), '# Core\n');
  writeFileSync(join(runtime.memoryHome, 'inputs', 'old.md'), '---\ntitle: old\n---\n\ndbmarker\n');
  return { runtime };
}

test('scan budgets stay bounded and report truncation and inconclusive reads', () => {
  const fixture = storageFixture();
  writeDoc(fixture, {}, '# One\n\nbudgetmarker\n');
  writeDoc(fixture, {}, '# Two\n\nbudgetmarker\n');
  const capped = searchMemoryStorage(fixture.runtime, fixture.projectRoot, 'budgetmarker', {
    mode: 'scan',
    maxFiles: 1,
  });
  assert.equal(capped.truncated, true);
  assert.equal(capped.scanStats.filesRead, 1);
  assert.ok(capped.skipped.some((skip) => skip.reason === 'max-files'));
  const byteCapped = searchMemoryStorage(fixture.runtime, fixture.projectRoot, 'budgetmarker', {
    mode: 'scan',
    maxTotalBytes: 1,
  });
  assert.equal(byteCapped.matches.length, 0);
  assert.equal(byteCapped.inconclusive.length, 2);
  assert.ok(byteCapped.inconclusive.every((item) => item.reasonCode === 'body-budget-exhausted'));
});

test('matches carry verification state and require reverification unless fresh', () => {
  const fixture = storageFixture();
  const verified = writeDoc(
    fixture,
    { sourceRefs: ['session:verified'] },
    '# Verified\n\nstatemarker\n',
  );
  writeDoc(fixture, {}, '# Unverified\n\nstatemarker\n');
  verify(fixture, verified);
  for (const mode of ['scan', 'fulltext'] as const) {
    if (mode === 'fulltext') {
      searchMemoryStorage(fixture.runtime, fixture.projectRoot, 'statemarker', {
        refreshIndex: true,
      });
    }
    const report = searchMemoryStorage(fixture.runtime, fixture.projectRoot, 'statemarker', {
      mode,
    });
    const fresh = report.matches.find((match) => match.memoryId === verified);
    assert.equal(fresh?.state, 'fresh');
    assert.equal(fresh?.requiresReverification, false);
    const unverified = report.matches.find((match) => match.memoryId !== verified);
    assert.equal(unverified?.state, 'unverified');
    assert.equal(unverified?.requiresReverification, true);
  }
});

test('empty corpora produce zero matches in all modes without errors', () => {
  const fixture = storageFixture();
  const auto = searchMemoryStorage(fixture.runtime, fixture.projectRoot, 'anything');
  assert.equal(auto.matches.length, 0);
  assert.equal(auto.candidates, 0);
  const scan = searchMemoryStorage(fixture.runtime, fixture.projectRoot, 'anything', {
    mode: 'scan',
  });
  assert.equal(scan.matches.length, 0);
  searchMemoryStorage(fixture.runtime, fixture.projectRoot, 'anything', { refreshIndex: true });
  const fulltext = searchMemoryStorage(fixture.runtime, fixture.projectRoot, 'anything', {
    mode: 'fulltext',
  });
  assert.equal(fulltext.matches.length, 0);
  assert.equal(fulltext.retrieval.usedMode, 'fulltext');
});
