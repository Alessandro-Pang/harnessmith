import assert from 'node:assert/strict';
import { test } from 'vitest';
import { storageFixture } from '../../../../__tests__/helpers/memory-storage.js';
import { discoverMemoryCandidates } from '../../input/memory-candidate-discovery.js';
import { captureEnvelopeFor } from '../../input/memory-capture-envelope.js';
import { parseBodyDocument } from '../../storage/memory-digest.js';
import { readStorageBody } from '../../storage/storage-body.js';
import { readDocumentRow, readDocumentSources } from '../../storage/storage-rows.js';
import { withStorageTransaction } from '../../storage/storage-transaction.js';
import { SimulatedCrashError } from '../../storage/write/write-journal.js';
import { readCaptureEventWindow } from '../capture-events.js';
import { runCapturePipeline } from '../capture-pipeline.js';

function structuredFindingEvent(
  overrides: {
    conclusion?: string;
    rationale?: string;
    application?: string;
    evidence?: string[];
    sourceRefs?: string[];
  } = {},
) {
  return {
    source: 'tool' as const,
    text: '',
    structured: {
      kind: 'finding' as const,
      conclusion: overrides.conclusion ?? 'The lock ordering causes the deadlock.',
      ...(overrides.rationale === undefined
        ? { rationale: 'Two writers acquire the same locks in opposite order.' }
        : { rationale: overrides.rationale }),
      ...(overrides.application === undefined
        ? { application: 'Acquire locks in a single canonical order.' }
        : { application: overrides.application }),
      evidence: overrides.evidence ?? ['Reproduced with two concurrent writers.'],
      sourceRefs: overrides.sourceRefs ?? ['file:src/locking/memory-lock.ts'],
    },
  };
}

function readRecord(fixture: ReturnType<typeof storageFixture>, memoryId: string) {
  return withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ db, root }) => {
    const row = readDocumentRow(db, memoryId);
    assert.ok(row, `expected memory_documents row ${memoryId}`);
    return {
      row,
      refs: readDocumentSources(db, memoryId),
      body: parseBodyDocument(readStorageBody(root, row.body_path)).body,
    };
  });
}

test('structured finding persists original rationale/application/evidence/sourceRefs, not capture:<date>', () => {
  const fixture = storageFixture();
  const result = runCapturePipeline(fixture.runtime, fixture.projectRoot, {
    events: [structuredFindingEvent()],
  });
  const candidate = result.candidates[0];
  assert.equal(candidate?.outcome, 'proposed');
  assert.ok(candidate?.memoryId);
  const { row, refs, body } = readRecord(fixture, candidate.memoryId);
  assert.equal(row.type, 'finding');
  assert.equal(row.status, 'proposed');
  // Original refs land in memory_sources and metadata; no synthetic capture:<date> replacement.
  assert.deepEqual(refs, ['file:src/locking/memory-lock.ts']);
  assert.ok(!refs.some((ref) => ref.startsWith('capture:')));
  // The narrative body keeps every structured section bounded and traceable.
  assert.match(body, /# 结论\n\nThe lock ordering causes the deadlock\./u);
  assert.match(body, /# 理由\n\nTwo writers acquire the same locks in opposite order\./u);
  assert.match(body, /# 应用\n\nAcquire locks in a single canonical order\./u);
  assert.match(body, /# 证据\n\n- Reproduced with two concurrent writers\./u);
  assert.match(body, /# 来源\n\n- file:src\/locking\/memory-lock\.ts/u);
});

test('structured experience keeps evidence and sourceRefs through the writer', () => {
  const fixture = storageFixture();
  const result = runCapturePipeline(fixture.runtime, fixture.projectRoot, {
    events: [
      {
        source: 'tool',
        text: '',
        structured: {
          kind: 'experience',
          conclusion: 'Retry without re-reading the baseline repeats the failure.',
          evidence: ['Observed in the recovery test.'],
          sourceRefs: ['test:memory-storage-write'],
        },
      },
    ],
  });
  const candidate = result.candidates[0];
  assert.equal(candidate?.outcome, 'proposed');
  assert.ok(candidate?.memoryId);
  const { row, refs, body } = readRecord(fixture, candidate.memoryId);
  assert.equal(row.type, 'experience');
  assert.deepEqual(refs, ['test:memory-storage-write']);
  assert.match(body, /# 证据\n\n- Observed in the recovery test\./u);
  assert.match(body, /# 来源\n\n- test:memory-storage-write/u);
});

test('same conclusion with new evidence or refs merges as source-update, not no-new-information', () => {
  const fixture = storageFixture();
  const first = runCapturePipeline(fixture.runtime, fixture.projectRoot, {
    events: [structuredFindingEvent()],
  });
  const firstCandidate = first.candidates[0];
  assert.equal(firstCandidate?.outcome, 'proposed');
  assert.ok(firstCandidate?.memoryId);

  const second = runCapturePipeline(fixture.runtime, fixture.projectRoot, {
    events: [
      structuredFindingEvent({
        evidence: ['Confirmed by a second independent trace.'],
        sourceRefs: ['file:src/locking/second-trace.ts'],
      }),
    ],
  });
  const merged = second.candidates[0];
  assert.equal(merged?.outcome, 'written');
  assert.equal(merged?.reasonCode, 'typed-source-update-ready');
  assert.equal(merged?.memoryId, firstCandidate.memoryId);

  const { row, refs, body } = readRecord(fixture, firstCandidate.memoryId);
  assert.equal(row.revision, 2);
  assert.equal(row.status, 'proposed');
  assert.deepEqual(refs, ['file:src/locking/memory-lock.ts', 'file:src/locking/second-trace.ts']);
  assert.match(body, /- Reproduced with two concurrent writers\./u);
  assert.match(body, /- Confirmed by a second independent trace\./u);
  const documents = withStorageTransaction(
    fixture.runtime,
    fixture.projectRoot,
    ({ db }) =>
      db.prepare('SELECT memory_id FROM memory_documents').all() as Array<{ memory_id: string }>,
  );
  assert.equal(documents.length, 1, 'source-update merges into the existing record');
});

test('identical structured fact stays skipped with no-new-information', () => {
  const fixture = storageFixture();
  const input = { events: [structuredFindingEvent()] };
  const first = runCapturePipeline(fixture.runtime, fixture.projectRoot, input);
  assert.equal(first.candidates[0]?.outcome, 'proposed');
  const second = runCapturePipeline(fixture.runtime, fixture.projectRoot, input);
  assert.equal(second.candidates[0]?.outcome, 'skipped');
  assert.equal(second.candidates[0]?.reasonCode, 'no-new-information');
});

test('secret material inside structured evidence fails the candidate without a durable write', () => {
  const fixture = storageFixture();
  const pem = ['-----BEGIN', 'DSA PRIVATE KEY-----'].join(' ');
  const result = runCapturePipeline(fixture.runtime, fixture.projectRoot, {
    events: [structuredFindingEvent({ evidence: [`trace contains ${pem}`] })],
  });
  assert.equal(result.candidates[0]?.outcome, 'failed');
  assert.equal(result.candidates[0]?.reasonCode, 'secret-detected');
  const documents = withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ db }) =>
    db.prepare('SELECT memory_id FROM memory_documents').all(),
  );
  assert.equal(documents.length, 0);
  const window = readCaptureEventWindow(fixture.runtime.stateRoot);
  assert.ok(!JSON.stringify(window.entries).includes('PRIVATE KEY'));
});

test('envelope input keeps candidateDigest continuous from discovery to capture events', () => {
  const fixture = storageFixture();
  const event = structuredFindingEvent();
  const [discovered] = discoverMemoryCandidates(event);
  assert.ok(discovered?.sourceDigest);
  const envelope = captureEnvelopeFor(discovered);
  const result = runCapturePipeline(fixture.runtime, fixture.projectRoot, {
    events: [],
    envelopes: [envelope],
  });
  assert.equal(result.candidates.length, 1);
  assert.equal(result.candidates[0]?.outcome, 'proposed');
  assert.equal(result.candidates[0]?.candidateDigest, discovered.sourceDigest);
  const window = readCaptureEventWindow(fixture.runtime.stateRoot);
  const runEvents = window.entries.filter((entry) => entry.runId === result.runId);
  assert.ok(runEvents.length >= 2);
  for (const entry of runEvents) {
    assert.equal(entry.candidateDigest, discovered.sourceDigest);
  }
  // The merged envelope payload keeps original refs, not a synthetic capture date.
  const { refs } = readRecord(fixture, result.candidates[0]?.memoryId ?? '');
  assert.deepEqual(refs, ['file:src/locking/memory-lock.ts']);
});

test('absolute or traversal sourceRefs fail the candidate with a stable reason code', () => {
  const fixture = storageFixture();
  for (const ref of ['/etc/passwd', 'file:../../escape.ts', 'C:\\Windows\\system32']) {
    const result = runCapturePipeline(fixture.runtime, fixture.projectRoot, {
      events: [structuredFindingEvent({ sourceRefs: [ref] })],
    });
    assert.equal(result.candidates[0]?.outcome, 'failed');
    assert.equal(result.candidates[0]?.reasonCode, 'invalid-source-reference');
  }
  const documents = withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ db }) =>
    db.prepare('SELECT memory_id FROM memory_documents').all(),
  );
  assert.equal(documents.length, 0);
});

test('discovery events are persisted before the writer runs (crash gap)', () => {
  const fixture = storageFixture();
  const crash: import('../capture-pipeline.js').CapturePipelineFault = {
    inject(at) {
      if (at === 'before-metadata-commit') {
        throw new SimulatedCrashError('before-metadata-commit');
      }
    },
  };
  assert.throws(
    () =>
      runCapturePipeline(
        fixture.runtime,
        fixture.projectRoot,
        {
          events: [
            {
              source: 'tool',
              text: '',
              structured: {
                kind: 'finding',
                conclusion: 'Crash-gap finding.',
                evidence: ['evidence'],
                sourceRefs: ['test:crash-gap'],
              },
            },
          ],
        },
        { fault: crash },
      ),
    SimulatedCrashError,
  );
  // The writer crashed mid-operation: discovery must already be on disk.
  const window = readCaptureEventWindow(fixture.runtime.stateRoot);
  assert.ok(
    window.entries.some(
      (entry) => entry.outcome === 'discovered' && entry.candidateKind === 'finding',
    ),
  );
});

test('a durable structured finding is distilled, not working state', () => {
  const fixture = storageFixture();
  const result = runCapturePipeline(fixture.runtime, fixture.projectRoot, {
    events: [
      {
        source: 'tool',
        text: '',
        structured: {
          kind: 'finding',
          conclusion: 'The lock ordering causes the deadlock.',
          rationale: 'Two writers acquire the same locks in opposite order.',
          application: 'Acquire locks in a single canonical order.',
          evidence: ['Reproduced with two concurrent writers.'],
          sourceRefs: ['file:src/locking/memory-lock.ts'],
        },
      },
    ],
  });
  assert.equal(result.candidates[0]?.outcome, 'proposed');
  const row = withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ db }) =>
    readDocumentRow(db, result.candidates[0]?.memoryId ?? ''),
  );
  assert.equal(row?.kind, 'distilled');
  assert.equal(row?.retention, 'durable');
});
