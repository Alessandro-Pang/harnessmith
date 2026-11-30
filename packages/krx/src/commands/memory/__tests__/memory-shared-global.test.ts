import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import { capturedIo, elementAt } from '../../../__tests__/helpers/harness.js';
import { storageFixture } from '../../../__tests__/helpers/memory-storage.js';
import { runCli } from '../../../cli.js';
import { reconcileProfileEntry } from '../../../lib/memory/profile/profile-store.js';
import { writeGlobalShared } from '../../../lib/memory/shared/global-shared-writer.js';
import { readCoreEntries } from '../../../lib/memory/storage/core-projection.js';
import { withStorageTransaction } from '../../../lib/memory/storage/storage-transaction.js';

const baseOptions = {
  kind: 'finding' as const,
  title: 'Bounded query lesson',
  conclusion: 'Every metadata query needs an explicit LIMIT.',
  rationale: 'Unbounded scans exhaust the startup budget.',
  application: 'Use boundedAll with a row cap.',
  evidence: ['Measured in the storage tests.'],
  sourceRefs: ['file:packages/krx/src/lib/memory/storage/storage-db.ts'],
  sourceProject: 'harnessmith',
  relevance: { paths: ['packages/krx/src'], workstreams: ['memory-core'], sessions: [] },
};

test('shared records keep sourceProject/sourceRefs/relevance and route through Global Core', () => {
  const fixture = storageFixture();
  const result = writeGlobalShared(fixture.runtime, baseOptions, capturedIo());
  assert.equal(result.action, 'created');
  const row = withStorageTransaction(
    fixture.runtime,
    'global',
    ({ db }) =>
      db
        .prepare('SELECT * FROM memory_documents WHERE memory_id = ?')
        .get(result.memoryId) as Record<string, unknown>,
  );
  assert.equal(row.namespace, 'global:shared');
  assert.equal(row.disclosure, 'shared');
  assert.equal(row.source_project, 'harnessmith');
  assert.equal(row.type, 'finding');
  assert.equal(row.kind, 'distilled');
  assert.equal(row.retention, 'durable');
  assert.deepEqual(JSON.parse(String(row.relevance_paths)), ['packages/krx/src']);
  assert.deepEqual(JSON.parse(String(row.relevance_workstreams)), ['memory-core']);
  const sources = withStorageTransaction(
    fixture.runtime,
    'global',
    ({ db }) =>
      db
        .prepare('SELECT source_ref FROM memory_sources WHERE memory_id = ?')
        .all(result.memoryId) as Array<{ source_ref: string }>,
  );
  assert.deepEqual(
    sources.map((source) => source.source_ref),
    baseOptions.sourceRefs,
  );
  const core = withStorageTransaction(fixture.runtime, 'global', ({ db }) => readCoreEntries(db));
  assert.ok(
    core.some(
      (entry) => entry.section === 'Shared Findings' && entry.memory_id === result.memoryId,
    ),
  );
});

test('Global Core routes User Profile and Shared Findings together', () => {
  const fixture = storageFixture();
  writeGlobalShared(fixture.runtime, baseOptions, capturedIo());
  withStorageTransaction(fixture.runtime, 'global', ({ db, now }) =>
    reconcileProfileEntry(
      db,
      {
        key: 'communication.language',
        value: '跨任务默认使用中文回答',
        evidence: 'explicit',
        confidence: 'high',
        sourceRef: 'chat:2026-11-29',
      },
      now,
    ),
  );
  const core = withStorageTransaction(fixture.runtime, 'global', ({ db }) => readCoreEntries(db));
  const sections = core.map((entry) => entry.section);
  assert.ok(sections.includes('User Profile'));
  assert.ok(sections.includes('Shared Findings'));
  assert.equal(core[0]?.reference, 'memory:profile');
});

test('identical shared conclusion is unchanged; new evidence updates with a parent digest', () => {
  const fixture = storageFixture();
  const first = writeGlobalShared(fixture.runtime, baseOptions, capturedIo());
  const repeat = writeGlobalShared(fixture.runtime, baseOptions, capturedIo());
  assert.equal(repeat.action, 'unchanged');
  assert.equal(repeat.contentDigest, first.contentDigest);
  const updated = writeGlobalShared(
    fixture.runtime,
    { ...baseOptions, evidence: ['Additional independent measurement.'] },
    capturedIo(),
  );
  assert.equal(updated.action, 'updated');
  assert.equal(updated.memoryId, first.memoryId);
  assert.notEqual(updated.contentDigest, first.contentDigest);
  const row = withStorageTransaction(
    fixture.runtime,
    'global',
    ({ db }) =>
      db
        .prepare('SELECT parent_content_digest, revision FROM memory_documents WHERE memory_id = ?')
        .get(first.memoryId) as { parent_content_digest: string; revision: number },
  );
  assert.equal(row.parent_content_digest, first.contentDigest);
  assert.equal(row.revision, 2);
});

test('legacy lessons are never auto-imported; occupied global roots fail closed', () => {
  const fixture = storageFixture();
  mkdirSync(fixture.globalRoot, { recursive: true });
  writeFileSync(
    join(fixture.globalRoot, 'bohrium-qa-module-lesson.md'),
    '---\ntitle: Old lesson\nschema-version: 1\n---\n\n# Old lesson body\n',
  );
  writeFileSync(join(fixture.globalRoot, 'core.md'), '# old core\n');
  assert.throws(
    () => writeGlobalShared(fixture.runtime, baseOptions, capturedIo()),
    /unsupported-schema|layout/,
  );
  // The old file stays untouched and is not routed.
  assert.equal(existsSync(join(fixture.globalRoot, 'bohrium-qa-module-lesson.md')), true);
  assert.equal(existsSync(join(fixture.globalRoot, 'metadata.sqlite')), false);
});

test('shared experience is a distinct type and project payloads cannot self-promote', () => {
  const fixture = storageFixture();
  const result = writeGlobalShared(
    fixture.runtime,
    {
      kind: 'experience',
      title: 'Recovery retry lesson',
      conclusion: 'Re-read the baseline before retrying a failed recovery.',
      evidence: ['Fault-injection suite.'],
      sourceRefs: ['test:memory-storage-write'],
      sourceProject: 'harnessmith',
    },
    capturedIo(),
  );
  const row = withStorageTransaction(
    fixture.runtime,
    'global',
    ({ db }) =>
      db.prepare('SELECT type FROM memory_documents WHERE memory_id = ?').get(result.memoryId) as {
        type: string;
      },
  );
  assert.equal(row.type, 'experience');
  assert.throws(
    () => writeGlobalShared(fixture.runtime, { ...baseOptions, sourceProject: '' }, capturedIo()),
    /sourceProject is required/,
  );
});

test('shared-write CLI writes through the explicit global writer', () => {
  const fixture = storageFixture();
  const payloadPath = join(fixture.root, 'shared-payload.json');
  writeFileSync(payloadPath, JSON.stringify(baseOptions));
  const io = capturedIo();
  assert.equal(
    runCli(['memory', 'shared-write', '--payload-file', payloadPath, '--json'], {
      runtime: fixture.runtime,
      io,
    }),
    0,
  );
  const result = JSON.parse(elementAt(io.logs, 0));
  assert.equal(result.namespace, 'global:shared');
  assert.equal(result.disclosure, 'shared');
  assert.equal(result.action, 'created');
});
