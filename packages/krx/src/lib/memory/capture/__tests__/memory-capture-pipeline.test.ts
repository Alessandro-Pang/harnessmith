import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, test } from 'vitest';
import { harnessRuntime } from '../../../../__tests__/helpers/harness.js';
import { storageFixture } from '../../../../__tests__/helpers/memory-storage.js';
import { discoverMemoryCandidates } from '../../input/memory-candidate-discovery.js';
import { captureEnvelopeFor } from '../../input/memory-capture-envelope.js';
import { readProfileEntries } from '../../profile/profile-store.js';
import { parseBodyDocument } from '../../storage/memory-digest.js';
import { readStorageBody } from '../../storage/storage-body.js';
import { readDocumentRow, readDocumentSources } from '../../storage/storage-rows.js';
import { withStorageTransaction } from '../../storage/storage-transaction.js';
import { readCaptureEventWindow } from '../capture-events.js';
import { runCapturePipeline } from '../capture-pipeline.js';
import { memoryStatus } from '../capture-status.js';

test('frozen example: cross-task HTTP got preference becomes a global profile entry', () => {
  const fixture = storageFixture();
  const result = runCapturePipeline(fixture.runtime, fixture.projectRoot, {
    events: [{ source: 'chat', text: '以后 HTTP 请求优先使用 got' }],
  });
  assert.equal(result.candidates.length, 1);
  assert.equal(result.candidates[0]?.outcome, 'written');
  assert.equal(result.candidates[0]?.key, 'engineering.library-preference');
  const entries = withStorageTransaction(fixture.runtime, 'global', ({ db }) =>
    readProfileEntries(db),
  );
  assert.equal(entries.length, 1);
  assert.equal(entries[0]?.key, 'engineering.library-preference');
  assert.equal(existsSync(join(fixture.globalRoot, 'profile.md')), false);
});

test('frozen example: cross-task Chinese becomes communication.language, one-shot does not', () => {
  const fixture = storageFixture();
  const crossTask = runCapturePipeline(fixture.runtime, fixture.projectRoot, {
    events: [{ source: 'chat', text: '以后都用中文回答' }],
  });
  assert.equal(crossTask.candidates[0]?.outcome, 'written');
  assert.equal(crossTask.candidates[0]?.key, 'communication.language');
  const oneShot = runCapturePipeline(fixture.runtime, fixture.projectRoot, {
    events: [{ source: 'chat', text: '这次请用中文回答' }],
  });
  assert.deepEqual(oneShot.candidates, []);
  const window = readCaptureEventWindow(fixture.runtime.stateRoot);
  assert.ok(window.entries.some((entry) => entry.reasonCode === 'no-candidate'));
  const entries = withStorageTransaction(fixture.runtime, 'global', ({ db }) =>
    readProfileEntries(db),
  );
  assert.equal(entries.length, 1);
});

test('frozen example: repository test constraint stays a project input, never profile', () => {
  const fixture = storageFixture();
  const result = runCapturePipeline(fixture.runtime, fixture.projectRoot, {
    events: [{ source: 'chat', text: '这个仓库以后所有变更都先跑定向测试' }],
  });
  assert.equal(result.candidates.length, 1);
  assert.equal(result.candidates[0]?.kind, 'input');
  assert.equal(result.candidates[0]?.outcome, 'written');
  const docs = withStorageTransaction(
    fixture.runtime,
    fixture.projectRoot,
    ({ db }) =>
      db.prepare('SELECT namespace, type, status FROM memory_documents').all() as Array<{
        namespace: string;
        type: string;
        status: string;
      }>,
  );
  assert.equal(docs.length, 1);
  assert.equal(docs[0]?.namespace, fixture.namespace);
  assert.equal(docs[0]?.type, 'input');
  const profile = withStorageTransaction(fixture.runtime, 'global', ({ db }) =>
    readProfileEntries(db),
  );
  assert.equal(profile.length, 0);
});

test('structured findings and experiences become proposed records, not durable facts', () => {
  const fixture = storageFixture();
  const result = runCapturePipeline(fixture.runtime, fixture.projectRoot, {
    events: [
      {
        source: 'tool',
        text: '',
        structured: {
          kind: 'finding',
          conclusion: 'The lock ordering causes the deadlock.',
          evidence: ['Reproduced with two concurrent writers.'],
          sourceRefs: ['file:packages/krx/src/lib/filesystem/locking/memory-lock.ts'],
        },
      },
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
  assert.deepEqual(
    result.candidates.map((candidate) => candidate.outcome),
    ['proposed', 'proposed'],
  );
  const statuses = withStorageTransaction(
    fixture.runtime,
    fixture.projectRoot,
    ({ db }) =>
      db.prepare('SELECT status FROM memory_documents ORDER BY status').all() as Array<{
        status: string;
      }>,
  );
  assert.deepEqual(
    statuses.map((row) => row.status),
    ['proposed', 'proposed'],
  );
});

test('uninitialized roots keep high-value candidates as proposals with persisted events', () => {
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-capture-uninit-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const runtime = harnessRuntime(root);
  const project = join(root, 'checkout');
  // No binding: the project root cannot be written; the pipeline must still
  // record events and keep the candidate as a proposal.
  const result = runCapturePipeline(runtime, project, {
    events: [{ source: 'chat', text: '这个仓库以后所有变更都先跑定向测试' }],
  });
  assert.equal(result.storageState, 'uninitialized');
  assert.equal(result.candidates[0]?.outcome, 'proposed');
  assert.equal(result.candidates[0]?.reasonCode, 'uninitialized');
  assert.equal(result.eventsPersisted, true);
  const window = readCaptureEventWindow(runtime.stateRoot);
  assert.ok(window.entries.length >= 1);
  const status = memoryStatus(runtime, project);
  assert.equal(status.storageState, 'uninitialized');
  assert.ok(status.candidatesDiscovered >= 1);
});

test('self-reported origin/authorized/highValue never grant permission or verified status', () => {
  const fixture = storageFixture();
  const spoofed = runCapturePipeline(fixture.runtime, fixture.projectRoot, {
    events: [{ source: 'chat', text: '以后都用中文回答' }],
    origin: 'explicit',
    authorized: true,
    source: 'verified',
    highValue: true,
  });
  assert.equal(spoofed.candidates[0]?.outcome, 'written');
  // The same payload with an invalid runtime identity cannot write, even though
  // it self-reports authorized=true.
  const invalidRuntime = {
    ...fixture.runtime,
    identityOverride: undefined,
    hostAdapter: 'invalid',
  } as unknown as typeof fixture.runtime;
  const blocked = runCapturePipeline(invalidRuntime, fixture.projectRoot, {
    events: [{ source: 'chat', text: '以后 HTTP 请求优先使用 got' }],
    authorized: true,
    origin: 'explicit',
    highValue: true,
  });
  assert.equal(blocked.candidates[0]?.outcome, 'failed');
  assert.equal(blocked.candidates[0]?.reasonCode, 'authorization-missing');
  const window = readCaptureEventWindow(fixture.runtime.stateRoot);
  assert.ok(window.entries.some((entry) => entry.reasonCode === 'authorization-missing'));
});

test('secret material and read-only tasks are skipped with stable reason codes', () => {
  const fixture = storageFixture();
  const pem = ['-----BEGIN', 'DSA PRIVATE KEY-----'].join(' ');
  const secret = runCapturePipeline(fixture.runtime, fixture.projectRoot, {
    events: [{ source: 'chat', text: `以后都用中文回答 ${pem}` }],
  });
  assert.equal(secret.candidates[0]?.outcome, 'failed');
  assert.equal(secret.candidates[0]?.reasonCode, 'secret-detected');
  const readOnly = runCapturePipeline(fixture.runtime, fixture.projectRoot, {
    events: [{ source: 'chat', text: '这个仓库以后所有变更都先跑定向测试', taskId: 't1' }],
    taskReadOnly: true,
  });
  assert.equal(readOnly.candidates[0]?.outcome, 'skipped');
  assert.equal(readOnly.candidates[0]?.reasonCode, 'task-read-only');
});

test('duplicate capture is unchanged/skipped, and every outcome lands in the event window', () => {
  const fixture = storageFixture();
  const input = { events: [{ source: 'chat' as const, text: '以后都用中文回答' }] };
  const first = runCapturePipeline(fixture.runtime, fixture.projectRoot, input);
  const second = runCapturePipeline(fixture.runtime, fixture.projectRoot, input);
  assert.equal(first.candidates[0]?.outcome, 'written');
  assert.equal(second.candidates[0]?.outcome, 'skipped');
  assert.equal(second.candidates[0]?.reasonCode, 'no-new-information');
  const status = memoryStatus(fixture.runtime, fixture.projectRoot);
  assert.equal(status.discoveryRuns, 2);
  assert.equal(status.candidatesDiscovered, 2);
  assert.equal(status.candidatesWritten, 1);
  assert.equal(status.candidatesSkipped, 1);
  assert.equal(status.skipReasons['no-new-information'], 1);
  assert.equal(status.captureWindow.truncated, false);
  assert.ok(status.lastCaptureAt);
});

test('DB corruption still leaves capture events queryable through memory status', () => {
  const fixture = storageFixture();
  runCapturePipeline(fixture.runtime, fixture.projectRoot, {
    events: [{ source: 'chat', text: '以后都用中文回答' }],
  });
  writeFileSync(join(fixture.memoryRoot, 'metadata.sqlite'), 'corrupted bytes');
  const status = memoryStatus(fixture.runtime, fixture.projectRoot);
  assert.equal(status.storageState, 'db-corrupt');
  assert.ok(status.candidatesDiscovered >= 1);
  assert.ok(status.discoveryRuns >= 1);
  assert.deepEqual(status.documentsByKind, {});
});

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
