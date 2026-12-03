import assert from 'node:assert/strict';
import { test } from 'vitest';
import { storageFixture } from '../../../../__tests__/helpers/memory-storage.js';
import { discoverMemoryCandidates } from '../../input/memory-candidate-discovery.js';
import { activateDocument } from '../../lifecycle/document-lifecycle.js';
import { readStorageBody } from '../../storage/check/storage-check.js';
import { parseBodyDocument } from '../../storage/memory-digest.js';
import { readDocumentRow, readDocumentSources } from '../../storage/storage-rows.js';
import { withStorageTransaction } from '../../storage/storage-transaction.js';
import { runCapturePipeline } from '../capture-pipeline.js';

const quietIo = { log() {}, error() {} };

test('structured finding keeps its evidence and real source refs end to end', () => {
  const fixture = storageFixture();
  const evidence = ['Reproduced with two concurrent writers.', 'Lock ordering trace attached.'];
  const sourceRefs = [
    'file:packages/krx/src/lib/filesystem/locking/memory-lock.ts',
    'test:lock-order',
  ];
  const candidates = discoverMemoryCandidates({
    source: 'tool',
    text: '',
    structured: {
      kind: 'finding',
      conclusion: 'The lock ordering causes the deadlock.',
      evidence,
      sourceRefs,
    },
  });
  assert.equal(candidates.length, 1);
  assert.deepEqual(candidates[0]?.structuredEvidence, evidence);
  assert.deepEqual(candidates[0]?.structuredSourceRefs, sourceRefs);
  const result = runCapturePipeline(fixture.runtime, fixture.projectRoot, {
    events: [
      {
        source: 'tool',
        text: '',
        structured: {
          kind: 'finding',
          conclusion: 'The lock ordering causes the deadlock.',
          evidence,
          sourceRefs,
        },
      },
    ],
  });
  assert.equal(result.candidates[0]?.outcome, 'proposed');
  const memoryId = result.candidates[0]?.memoryId ?? '';
  assert.ok(memoryId);
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db }) => {
    assert.deepEqual(readDocumentSources(db, memoryId), [...sourceRefs].sort());
    const row = readDocumentRow(db, memoryId);
    assert.ok(row);
    const body = parseBodyDocument(readStorageBody(root, row.body_path)).body;
    for (const item of evidence) {
      assert.ok(body.includes(item), `body must retain evidence: ${item}`);
    }
    assert.ok(body.includes('The lock ordering causes the deadlock.'));
  });
});

test('structured experience keeps its evidence and real source refs end to end', () => {
  const fixture = storageFixture();
  const evidence = ['Observed in the recovery test.'];
  const sourceRefs = ['test:memory-storage-write'];
  const result = runCapturePipeline(fixture.runtime, fixture.projectRoot, {
    events: [
      {
        source: 'tool',
        text: '',
        structured: {
          kind: 'experience',
          conclusion: 'Retry without re-reading the baseline repeats the failure.',
          evidence,
          sourceRefs,
        },
      },
    ],
  });
  assert.equal(result.candidates[0]?.outcome, 'proposed');
  const memoryId = result.candidates[0]?.memoryId ?? '';
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db }) => {
    assert.deepEqual(readDocumentSources(db, memoryId), sourceRefs);
    const row = readDocumentRow(db, memoryId);
    assert.ok(row);
    const body = parseBodyDocument(readStorageBody(root, row.body_path)).body;
    assert.ok(body.includes('Observed in the recovery test.'));
  });
});

test('automatic durable input lands as proposed, never active', () => {
  const fixture = storageFixture();
  const result = runCapturePipeline(fixture.runtime, fixture.projectRoot, {
    events: [{ source: 'chat', text: '这个仓库以后所有变更都先跑定向测试' }],
  });
  assert.equal(result.candidates[0]?.kind, 'input');
  assert.equal(result.candidates[0]?.outcome, 'proposed');
  const memoryId = result.candidates[0]?.memoryId ?? '';
  assert.ok(memoryId);
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ db }) => {
    assert.equal(readDocumentRow(db, memoryId)?.status, 'proposed');
  });
});

test('workstream acceptance input stays an active session record', () => {
  const fixture = storageFixture();
  const result = runCapturePipeline(fixture.runtime, fixture.projectRoot, {
    events: [
      { source: 'chat', taskId: 't1', text: '本次评审必须先检查当前 diff，再报告可定位的问题。' },
    ],
  });
  assert.equal(result.candidates[0]?.outcome, 'written');
  const memoryId = result.candidates[0]?.memoryId ?? '';
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ db }) => {
    assert.equal(readDocumentRow(db, memoryId)?.status, 'active');
  });
});

test('explicit user activation is a separate typed lifecycle step', () => {
  const fixture = storageFixture();
  const result = runCapturePipeline(fixture.runtime, fixture.projectRoot, {
    events: [{ source: 'chat', text: '这个仓库以后所有变更都先跑定向测试' }],
  });
  const memoryId = result.candidates[0]?.memoryId ?? '';
  const activated = activateDocument(fixture.runtime, fixture.projectRoot, memoryId, quietIo);
  assert.equal(activated.status, 'active');
  assert.equal(activated.action, 'updated');
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ db }) => {
    assert.equal(readDocumentRow(db, memoryId)?.status, 'active');
  });
  // Activation is not idempotent-active: a second call fails closed.
  assert.throws(
    () => activateDocument(fixture.runtime, fixture.projectRoot, memoryId, quietIo),
    /cannot be activated|already active/,
  );
});
