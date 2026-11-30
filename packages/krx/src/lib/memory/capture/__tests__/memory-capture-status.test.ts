import assert from 'node:assert/strict';
import { test } from 'vitest';
import { storageFixture, testDocument } from '../../../../__tests__/helpers/memory-storage.js';
import { documentContentDigest } from '../../storage/memory-digest.js';
import { withImmediateTransaction } from '../../storage/storage-db.js';
import { upsertDocumentRow } from '../../storage/storage-rows.js';
import { withStorageTransaction } from '../../storage/storage-transaction.js';
import { appendCaptureEvents, newCaptureEventId, newCaptureRunId } from '../capture-events.js';
import { runCapturePipeline } from '../capture-pipeline.js';
import { memoryStatus } from '../capture-status.js';

function seed(fixture: ReturnType<typeof storageFixture>, count: number): void {
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ db }) => {
    withImmediateTransaction(db, () => {
      for (let index = 0; index < count; index += 1) {
        const input = testDocument(fixture.namespace, { title: `Seed ${index}` });
        upsertDocumentRow(db, {
          ...input.metadata,
          revision: 1,
          contentDigest: documentContentDigest({ ...input.metadata, revision: 1 }, input.body),
        });
      }
    });
  });
}

test('no-candidate runs never inflate candidatesDiscovered', () => {
  const fixture = storageFixture();
  const result = runCapturePipeline(fixture.runtime, fixture.projectRoot, {
    events: [{ source: 'chat', text: '这次请用中文回答' }],
  });
  assert.deepEqual(result.candidates, []);
  const status = memoryStatus(fixture.runtime, fixture.projectRoot);
  assert.equal(status.discoveryRuns, 1);
  assert.equal(status.candidatesDiscovered, 0);
});

test('verification statistics cover every document beyond the 256-row page', () => {
  const fixture = storageFixture();
  seed(fixture, 257);
  const status = memoryStatus(fixture.runtime, fixture.projectRoot);
  const verified = Object.values(status.documentsByVerification).reduce((a, b) => a + b, 0);
  assert.equal(verified, 257);
  assert.deepEqual(status.verificationWindow, { assessed: 257, total: 257, truncated: false });
});

test('Core reachability counts are exact beyond 256 unreachable documents', () => {
  const fixture = storageFixture();
  seed(fixture, 257);
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ db }) => {
    db.exec('DELETE FROM core_entries');
  });
  const status = memoryStatus(fixture.runtime, fixture.projectRoot);
  assert.equal(status.unindexedDocuments, 257);
  assert.deepEqual(status.coreReachable, { reachable: 0, active: 257 });
});

test('age-dropped events mark the capture window truncated', () => {
  const fixture = storageFixture();
  const old = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000).toISOString();
  const recent = new Date().toISOString();
  appendCaptureEvents(fixture.runtime.stateRoot, [
    {
      schemaVersion: 2,
      eventId: newCaptureEventId(),
      runId: newCaptureRunId(),
      at: old,
      outcome: 'discovered',
      reasonCode: 'explicit-cross-task-language',
      candidateKind: 'profile',
    },
    {
      schemaVersion: 2,
      eventId: newCaptureEventId(),
      runId: newCaptureRunId(),
      at: recent,
      outcome: 'written',
      reasonCode: 'profile-reconciled',
      candidateKind: 'profile',
    },
  ]);
  const status = memoryStatus(fixture.runtime, fixture.projectRoot);
  assert.equal(status.captureWindow.truncated, true);
  assert.equal(status.captureWindow.since, recent);
});
