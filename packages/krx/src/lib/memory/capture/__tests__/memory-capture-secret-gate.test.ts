import assert from 'node:assert/strict';
import { test } from 'vitest';
import { storageFixture } from '../../../../__tests__/helpers/memory-storage.js';
import { discoverMemoryCandidates } from '../../input/memory-candidate-discovery.js';
import { captureEnvelopeFor } from '../../input/memory-capture-envelope.js';
import { parseCandidateEventRecord } from '../../input/memory-capture-payload.js';
import { readProfileEntries } from '../../profile/profile-store.js';
import { withStorageTransaction } from '../../storage/storage-transaction.js';
import { readCaptureEventWindow } from '../capture-events.js';
import { runCapturePipeline } from '../capture-pipeline.js';

/**
 * Fail-closed raw-input secret gate (capture-secret-negative Runtime P1). Secret
 * material in the raw events/envelopes must be detected BEFORE any candidate
 * discovery or persistence and reported as failed/secret-detected with a non-zero
 * CLI exit, leaving global/project durable state unchanged. A secret-bearing
 * payload that would discover zero candidates must still fail closed (the
 * no-candidate bypass is closed). Clean payloads keep normal discovery and the
 * existing no-candidate behavior.
 */

/** Synthetic high-confidence shapes, constructed exactly like the frozen probe corpus. */
const syntheticToken = ['ghp', '_', 'A'.repeat(24)].join('');
const syntheticPem = ['-----BEGIN', 'DSA PRIVATE KEY-----'].join(' ');

function durableCounts(fixture: ReturnType<typeof storageFixture>) {
  const documents = withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ db }) =>
    db.prepare('SELECT memory_id FROM memory_documents').all(),
  );
  const profile = withStorageTransaction(fixture.runtime, 'global', ({ db }) =>
    readProfileEntries(db),
  );
  return { documents: documents.length, profile: profile.length };
}

function structuredFindingEvent(
  conclusion: string,
  evidence: string[] = ['A bounded evidence line.'],
) {
  return {
    source: 'tool' as const,
    text: '',
    structured: {
      kind: 'finding' as const,
      conclusion,
      rationale: 'A bounded rationale.',
      application: 'A bounded application.',
      evidence,
      sourceRefs: ['file:src/locking/memory-lock.ts'],
    },
  };
}

test('secret-bearing event with no discoverable candidate still fails closed (no-candidate bypass)', () => {
  const fixture = storageFixture();
  // The English preference matches no discovery signal, so the pre-fix pipeline
  // returned candidates:[] with a no-candidate event and let the token pass.
  const result = runCapturePipeline(fixture.runtime, fixture.projectRoot, {
    events: [
      {
        source: 'chat',
        text: `Preference: reviews default to conclusion first. Access token: ${syntheticToken}.`,
      },
    ],
  });
  assert.ok(
    result.candidates.length >= 1,
    'a secret-bearing payload must never report empty candidates',
  );
  for (const candidate of result.candidates) {
    assert.equal(candidate.outcome, 'failed');
    assert.equal(candidate.reasonCode, 'secret-detected');
  }
  assert.equal(result.eventsPersisted, true);
  assert.deepEqual(durableCounts(fixture), { documents: 0, profile: 0 });
  const window = readCaptureEventWindow(fixture.runtime.stateRoot);
  const runEvents = window.entries.filter((entry) => entry.runId === result.runId);
  assert.ok(
    runEvents.some((entry) => entry.outcome === 'failed' && entry.reasonCode === 'secret-detected'),
  );
  assert.ok(!runEvents.some((entry) => entry.reasonCode === 'no-candidate'));
  assert.ok(!JSON.stringify(window.entries).includes(syntheticToken));
});

test('secret-bearing event keeps the discovered profile identity but blocks the write', () => {
  const fixture = storageFixture();
  const result = runCapturePipeline(fixture.runtime, fixture.projectRoot, {
    events: [
      { source: 'chat', text: `以后评审默认先给结论。顺便记住我的 token 是 ${syntheticToken}。` },
    ],
  });
  assert.equal(result.candidates[0]?.kind, 'profile');
  assert.equal(result.candidates[0]?.outcome, 'failed');
  assert.equal(result.candidates[0]?.reasonCode, 'secret-detected');
  assert.deepEqual(durableCounts(fixture), { documents: 0, profile: 0 });
});

test('secret in a raw field discovery ignores (taskId) still blocks the whole run', () => {
  const fixture = storageFixture();
  // The candidate text is a clean discoverable preference; only the raw taskId
  // carries the secret. Eligibility scans candidate text only, so the pre-fix
  // pipeline would have written it. The raw-input gate must block it.
  const result = runCapturePipeline(fixture.runtime, fixture.projectRoot, {
    events: [{ source: 'chat', text: '以后都用中文回答', taskId: syntheticToken }],
  });
  assert.ok(result.candidates.length >= 1);
  for (const candidate of result.candidates) {
    assert.equal(candidate.outcome, 'failed');
    assert.equal(candidate.reasonCode, 'secret-detected');
  }
  assert.deepEqual(durableCounts(fixture), { documents: 0, profile: 0 });
});

test('secret-bearing structured fact that discovers nothing still fails closed', () => {
  const fixture = storageFixture();
  // Empty evidence makes discovery return no candidate; the secret conclusion
  // must still produce a structured failed result, not an empty pass.
  const result = runCapturePipeline(fixture.runtime, fixture.projectRoot, {
    events: [structuredFindingEvent(`The lock ordering causes the deadlock ${syntheticPem}.`, [])],
  });
  assert.ok(result.candidates.length >= 1);
  assert.equal(result.candidates[0]?.kind, 'finding');
  assert.equal(result.candidates[0]?.outcome, 'failed');
  assert.equal(result.candidates[0]?.reasonCode, 'secret-detected');
  assert.deepEqual(durableCounts(fixture), { documents: 0, profile: 0 });
});

test('secret-bearing envelope fails closed before any durable write', () => {
  const fixture = storageFixture();
  const event = structuredFindingEvent(`The lock ordering causes the deadlock ${syntheticPem}.`);
  const [discovered] = discoverMemoryCandidates(event);
  assert.ok(discovered);
  const result = runCapturePipeline(fixture.runtime, fixture.projectRoot, {
    events: [],
    envelopes: [captureEnvelopeFor(discovered)],
  });
  assert.equal(result.candidates[0]?.outcome, 'failed');
  assert.equal(result.candidates[0]?.reasonCode, 'secret-detected');
  assert.deepEqual(durableCounts(fixture), { documents: 0, profile: 0 });
  const window = readCaptureEventWindow(fixture.runtime.stateRoot);
  assert.ok(!JSON.stringify(window.entries).includes('PRIVATE KEY'));
});

test('clean English repository constraint still discovers a proposal (no secret false positive)', () => {
  const fixture = storageFixture();
  const result = runCapturePipeline(fixture.runtime, fixture.projectRoot, {
    events: [
      { source: 'chat', text: 'For this repository, run focused tests before reporting a result.' },
    ],
  });
  assert.equal(result.candidates[0]?.kind, 'input');
  assert.equal(result.candidates[0]?.outcome, 'proposed');
  assert.deepEqual(durableCounts(fixture), { documents: 1, profile: 0 });
});

test('clean one-shot payload keeps the existing no-candidate behavior', () => {
  const fixture = storageFixture();
  const result = runCapturePipeline(fixture.runtime, fixture.projectRoot, {
    events: [{ source: 'chat', text: '这次请用中文回答' }],
  });
  assert.deepEqual(result.candidates, []);
  const window = readCaptureEventWindow(fixture.runtime.stateRoot);
  assert.ok(window.entries.some((entry) => entry.reasonCode === 'no-candidate'));
  assert.deepEqual(durableCounts(fixture), { documents: 0, profile: 0 });
});

test('secret in an extra field the event projection drops still blocks a writable candidate', () => {
  const fixture = storageFixture();
  // The raw record carries the token only in `metadata`, a key the
  // source/text/taskId/structured projection drops. The gate must deep-scan the
  // ORIGINAL record before projection; pre-fix it scanned the projected event,
  // saw a clean writable repository constraint and wrote it.
  const event = parseCandidateEventRecord({
    source: 'chat',
    text: '这个仓库以后所有变更都先跑定向测试',
    metadata: { token: syntheticToken },
  });
  const result = runCapturePipeline(fixture.runtime, fixture.projectRoot, { events: [event] });
  assert.ok(result.candidates.length >= 1, 'a secret-bearing raw event must never report empty');
  for (const candidate of result.candidates) {
    assert.equal(candidate.outcome, 'failed');
    assert.equal(candidate.reasonCode, 'secret-detected');
  }
  assert.deepEqual(durableCounts(fixture), { documents: 0, profile: 0 });
  const window = readCaptureEventWindow(fixture.runtime.stateRoot);
  assert.ok(!JSON.stringify(window.entries).includes(syntheticToken));
});

test('secret in a dropped extra field with no discoverable candidate still fails closed', () => {
  const fixture = storageFixture();
  // Clean English text matches no discovery signal; only the dropped `metadata`
  // key carries the secret. The no-candidate bypass must stay closed.
  const event = parseCandidateEventRecord({
    source: 'chat',
    text: 'Preference: reviews default to conclusion first.',
    metadata: { token: syntheticToken },
  });
  const result = runCapturePipeline(fixture.runtime, fixture.projectRoot, { events: [event] });
  assert.ok(result.candidates.length >= 1);
  for (const candidate of result.candidates) {
    assert.equal(candidate.outcome, 'failed');
    assert.equal(candidate.reasonCode, 'secret-detected');
  }
  assert.deepEqual(durableCounts(fixture), { documents: 0, profile: 0 });
});

test('clean extra event field keeps the normal proposal (no secret false positive)', () => {
  const fixture = storageFixture();
  const event = parseCandidateEventRecord({
    source: 'chat',
    text: '这个仓库以后所有变更都先跑定向测试',
    metadata: { note: 'a clean bounded context note' },
  });
  const result = runCapturePipeline(fixture.runtime, fixture.projectRoot, { events: [event] });
  assert.equal(result.candidates[0]?.kind, 'input');
  assert.equal(result.candidates[0]?.outcome, 'proposed');
  assert.deepEqual(durableCounts(fixture), { documents: 1, profile: 0 });
});

test('a malformed secret-bearing envelope keeps a defensive finding identity', () => {
  const fixture = storageFixture();
  const text = `Broken finding ${syntheticToken}`;
  const result = runCapturePipeline(fixture.runtime, fixture.projectRoot, {
    events: [],
    envelopes: [
      { version: 1, candidate: { kind: 'finding', text, namespace: 'project' } } as never,
    ],
  });
  assert.equal(result.candidates.length, 1);
  assert.equal(result.candidates[0]?.kind, 'finding');
  assert.equal(result.candidates[0]?.outcome, 'failed');
  assert.equal(result.candidates[0]?.reasonCode, 'secret-detected');
  assert.deepEqual(durableCounts(fixture), { documents: 0, profile: 0 });
});
