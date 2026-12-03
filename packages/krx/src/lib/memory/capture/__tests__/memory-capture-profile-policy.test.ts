import assert from 'node:assert/strict';
import { test } from 'vitest';
import { storageFixture } from '../../../../__tests__/helpers/memory-storage.js';
import { reconcileProfile } from '../../../../commands/memory/memory-profile.js';
import {
  discoverMemoryCandidates,
  type MemoryCandidate,
} from '../../input/memory-candidate-discovery.js';
import {
  type CaptureEligibilityInput,
  evaluateCaptureEligibility,
} from '../../input/memory-capture-eligibility.js';
import {
  captureEnvelopeFor,
  evaluateCaptureEnvelope,
} from '../../input/memory-capture-envelope.js';
import { readProfileEntries, reconcileProfileEntry } from '../../profile/profile-store.js';
import { withStorageTransaction } from '../../storage/storage-transaction.js';
import { runCapturePipeline } from '../capture-pipeline.js';
import { reconcileProfileCandidate } from '../capture-writer.js';

const now = '2026-12-02T00:00:00.000Z';

function profileCandidate(overrides: Partial<MemoryCandidate> = {}): MemoryCandidate {
  return {
    version: 1,
    kind: 'profile',
    purpose: 'explicit-retain',
    retention: 'durable',
    evidence: 'explicit',
    confidence: 'high',
    text: 'Lead with the conclusion.',
    source: 'chat',
    key: 'communication.conclusion-first',
    namespace: 'global',
    reasonCode: 'explicit-cross-task-standard',
    ...overrides,
  };
}

function eligibilityInput(
  overrides: Partial<CaptureEligibilityInput> = {},
): CaptureEligibilityInput {
  return {
    evaluation: 'complete',
    candidateKind: 'profile',
    retention: 'durable',
    taskReadOnly: false,
    highValue: true,
    rootInitialized: true,
    typedWriter: 'reconcile-profile',
    authorized: true,
    source: 'verified',
    containsSecret: false,
    sensitiveData: 'none',
    cheaplyRecoverable: false,
    oneShotAuthorization: false,
    authoritativeDuplicate: false,
    existingMatch: 'none',
    ...overrides,
  };
}

/** Issue 1: a non-verified profile source stays a candidate (proposed), never a write. */
test('profile candidates without a verified explicit source stay proposed, not blocked or written', () => {
  for (const source of ['missing', 'inferred'] as const) {
    const result = evaluateCaptureEligibility(eligibilityInput({ source }));
    assert.equal(result.status, 'proposed');
    assert.equal(result.eligible, false);
    assert.equal(result.reasonCode, 'profile-candidate-only');
  }
  // A verified explicit/high profile candidate still reconciles.
  const ready = evaluateCaptureEligibility(eligibilityInput());
  assert.equal(ready.eligible, true);
  assert.equal(ready.reasonCode, 'typed-create-ready');
});

test('an observed profile envelope evaluates to a candidate-only proposal', () => {
  const envelope = captureEnvelopeFor(
    profileCandidate({
      evidence: 'observed',
      confidence: 'medium',
      reasonCode: 'repeated-observation',
    }),
  );
  const result = evaluateCaptureEnvelope(envelope);
  assert.equal(result.status, 'proposed');
  assert.equal(result.eligible, false);
  assert.equal(result.reasonCode, 'profile-candidate-only');
});

/** Issue 1: the writer must not upgrade observed evidence to explicit/high. */
test('reconcileProfileCandidate passes real evidence through and blocks observed writes', () => {
  const fixture = storageFixture();
  const outcome = reconcileProfileCandidate(
    fixture.runtime,
    profileCandidate({ evidence: 'observed', confidence: 'high' }),
    now,
  );
  assert.equal(outcome.outcome, 'failed');
  assert.equal(outcome.reasonCode, 'not-explicit-high');
  const entries = withStorageTransaction(fixture.runtime, 'global', ({ db }) =>
    readProfileEntries(db),
  );
  assert.equal(entries.length, 0);
});

/** Issue 1: the reconcile-profile CLI command also refuses observed evidence. */
test('reconcile-profile rejects observed evidence before any write', () => {
  const fixture = storageFixture();
  assert.throws(
    () =>
      reconcileProfile(fixture.runtime, {
        key: 'communication.conclusion-first',
        conclusion: 'Lead with the conclusion.',
        evidence: 'observed',
        confidence: 'high',
      }),
    /explicit evidence with high confidence/,
  );
  const entries = withStorageTransaction(fixture.runtime, 'global', ({ db }) =>
    readProfileEntries(db),
  );
  assert.equal(entries.length, 0);
});

/** Issue 1: repeated observation through the fixed pipeline never writes the profile. */
test('repeated-observation chat events stay proposed with an empty canonical profile', () => {
  for (const text of ['我连续几次都要求你先给结论。', 'I keep asking for the conclusion first.']) {
    const fixture = storageFixture();
    const result = runCapturePipeline(fixture.runtime, fixture.projectRoot, {
      events: [{ source: 'chat', text }],
    });
    assert.equal(result.candidates.length, 1, text);
    assert.equal(result.candidates[0]?.outcome, 'proposed', text);
    assert.equal(result.candidates[0]?.reasonCode, 'profile-candidate-only', text);
    const entries = withStorageTransaction(fixture.runtime, 'global', ({ db }) =>
      readProfileEntries(db),
    );
    assert.equal(entries.length, 0, text);
  }
});

/** Issue 3: updating an existing conclusion-first must not invent a review-standard key. */
test('capture updates an existing conclusion-first in place with revision and parent digest', () => {
  const fixture = storageFixture();
  withStorageTransaction(fixture.runtime, 'global', ({ db }) =>
    reconcileProfileEntry(
      db,
      {
        key: 'communication.conclusion-first',
        value: 'Start reviews with the conclusion.',
        evidence: 'explicit',
        confidence: 'high',
        sourceRef: 'chat:2026-12-01',
      },
      now,
    ),
  );
  const result = runCapturePipeline(fixture.runtime, fixture.projectRoot, {
    events: [{ source: 'chat', text: '以后评审改为只给关键风险，不要展开背景。' }],
  });
  assert.equal(result.candidates.length, 1);
  assert.equal(result.candidates[0]?.outcome, 'written');
  assert.equal(result.candidates[0]?.key, 'communication.conclusion-first');
  const entries = withStorageTransaction(fixture.runtime, 'global', ({ db }) =>
    readProfileEntries(db),
  );
  assert.equal(entries.length, 1);
  const entry = entries[0];
  assert.equal(entry?.key, 'communication.conclusion-first');
  assert.equal(entry?.revision, 2);
  assert.ok(entry?.parent_content_digest);
  assert.equal(entry?.value, '以后评审改为只给关键风险，不要展开背景。');
});

test('an empty profile still creates engineering.review-standard for a full review standard', () => {
  const fixture = storageFixture();
  const result = runCapturePipeline(fixture.runtime, fixture.projectRoot, {
    events: [{ source: 'chat', text: '以后代码评审默认先给结论，再列风险和证据。' }],
  });
  assert.equal(result.candidates[0]?.outcome, 'written');
  assert.equal(result.candidates[0]?.key, 'engineering.review-standard');
  const entries = withStorageTransaction(fixture.runtime, 'global', ({ db }) =>
    readProfileEntries(db),
  );
  assert.equal(entries.length, 1);
  assert.equal(entries[0]?.key, 'engineering.review-standard');
});

/** Issue 4: a durable project constraint is a typed active input, never a handoff/proposal. */
test('a durable project constraint is captured as an active project input', () => {
  for (const text of [
    '这个仓库以后所有变更都先跑定向测试',
    '这个仓库以后所有提交都必须经过 CI 检查。',
  ]) {
    const fixture = storageFixture();
    const result = runCapturePipeline(fixture.runtime, fixture.projectRoot, {
      events: [{ source: 'chat', text }],
    });
    assert.equal(result.candidates.length, 1, text);
    assert.equal(result.candidates[0]?.kind, 'input', text);
    assert.equal(result.candidates[0]?.outcome, 'written', text);
    assert.equal(result.candidates[0]?.reasonCode, 'typed-create-ready', text);
    const docs = withStorageTransaction(
      fixture.runtime,
      fixture.projectRoot,
      ({ db }) =>
        db
          .prepare('SELECT namespace, type, kind, status, retention FROM memory_documents')
          .all() as Array<{
          namespace: string;
          type: string;
          kind: string;
          status: string;
          retention: string;
        }>,
    );
    assert.equal(docs.length, 1, text);
    assert.equal(docs[0]?.type, 'input', text);
    assert.equal(docs[0]?.kind, 'input', text);
    assert.equal(docs[0]?.status, 'active', text);
    assert.equal(docs[0]?.retention, 'durable', text);
    assert.equal(docs[0]?.namespace, fixture.namespace, text);
    const profile = withStorageTransaction(fixture.runtime, 'global', ({ db }) =>
      readProfileEntries(db),
    );
    assert.equal(profile.length, 0, text);
  }
});

test('discovered conclusion-first and repeated candidates survive envelope parsing', () => {
  const fixture = storageFixture();
  for (const text of ['以后评审先给结论', '我连续几次都要求你先给结论。']) {
    const [candidate] = discoverMemoryCandidates({ source: 'chat', text });
    assert.ok(candidate, text);
    const envelope = captureEnvelopeFor(candidate);
    const result = runCapturePipeline(fixture.runtime, fixture.projectRoot, {
      events: [],
      envelopes: [envelope],
    });
    assert.equal(result.candidates.length, 1, text);
    assert.equal(result.candidates[0]?.candidateDigest, candidate.sourceDigest, text);
  }
});
