import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, test } from 'vitest';
import { harnessRuntime } from '../../../../__tests__/helpers/harness.js';
import { storageFixture } from '../../../../__tests__/helpers/memory-storage.js';
import { readProfileEntries } from '../../profile/profile-store.js';
import { withStorageTransaction } from '../../storage/storage-transaction.js';
import { SimulatedCrashError } from '../../storage/write/write-journal.js';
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
  // Automatic durable capture is proposal-first; activation is explicit.
  assert.equal(result.candidates[0]?.outcome, 'proposed');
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
  assert.equal(docs[0]?.status, 'proposed');
  const profile = withStorageTransaction(fixture.runtime, 'global', ({ db }) =>
    readProfileEntries(db),
  );
  assert.equal(profile.length, 0);
});

test('current/this project scope forms stay project inputs with an empty global profile', () => {
  const fixture = storageFixture();
  for (const text of ['当前项目以后 HTTP 请求优先使用 got', '此仓库以后都用中文回答']) {
    const result = runCapturePipeline(fixture.runtime, fixture.projectRoot, {
      events: [{ source: 'chat', text }],
    });
    assert.equal(result.candidates.length, 1, text);
    assert.equal(result.candidates[0]?.kind, 'input', text);
    // Automatic durable capture is proposal-first; activation is explicit.
    assert.equal(result.candidates[0]?.outcome, 'proposed', text);
  }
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
  assert.equal(docs.length, 2);
  assert.ok(docs.every((row) => row.namespace === fixture.namespace));
  assert.ok(docs.every((row) => row.type === 'input' && row.status === 'proposed'));
  const profile = withStorageTransaction(fixture.runtime, 'global', ({ db }) =>
    readProfileEntries(db),
  );
  assert.equal(profile.length, 0);
  // A truly global preference still reconciles into the global profile.
  const global = runCapturePipeline(fixture.runtime, fixture.projectRoot, {
    events: [{ source: 'chat', text: '以后 HTTP 请求优先使用 got' }],
  });
  assert.equal(global.candidates[0]?.outcome, 'written');
  const after = withStorageTransaction(fixture.runtime, 'global', ({ db }) =>
    readProfileEntries(db),
  );
  assert.equal(after.length, 1);
  assert.equal(after[0]?.key, 'engineering.library-preference');
});

test('role requests never write identity profile; explicit role assertions do', () => {
  const fixture = storageFixture();
  const request = runCapturePipeline(fixture.runtime, fixture.projectRoot, {
    events: [{ source: 'chat', text: '我的PR需要维护者审阅' }],
  });
  assert.deepEqual(request.candidates, []);
  const empty = withStorageTransaction(fixture.runtime, 'global', ({ db }) =>
    readProfileEntries(db),
  );
  assert.equal(empty.length, 0);
  const assertion = runCapturePipeline(fixture.runtime, fixture.projectRoot, {
    events: [{ source: 'chat', text: '我是后端工程师' }],
  });
  assert.equal(assertion.candidates[0]?.outcome, 'written');
  assert.equal(assertion.candidates[0]?.key, 'identity.current-role');
  const entries = withStorageTransaction(fixture.runtime, 'global', ({ db }) =>
    readProfileEntries(db),
  );
  assert.equal(entries.length, 1);
  assert.equal(entries[0]?.key, 'identity.current-role');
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
