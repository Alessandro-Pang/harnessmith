import assert from 'node:assert/strict';
import { test } from 'vitest';
import {
  type CandidateDiscoveryEvent,
  discoverMemoryCandidates,
} from '../../input/memory-candidate-discovery.js';
import { captureEnvelopeFor } from '../../input/memory-capture-envelope.js';
import { revalidatedEnvelopeCandidate } from '../capture-envelope-revalidation.js';

function envelopeFor(event: CandidateDiscoveryEvent) {
  const [candidate] = discoverMemoryCandidates(event);
  assert.ok(candidate, 'discovery must produce a candidate for this fixture');
  return captureEnvelopeFor(candidate);
}

const discoveryFixtures: CandidateDiscoveryEvent[] = [
  { source: 'chat', text: '以后都用中文回答' },
  { source: 'chat', text: '以后 HTTP 请求优先使用 got' },
  { source: 'chat', text: '这个仓库以后所有变更都先跑定向测试' },
  { source: 'chat', text: '这次必须先跑定向测试', taskId: 'workstream-1' },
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
];

test.each(discoveryFixtures)('a genuine envelope round-trips through discovery: %o', (event) => {
  const envelope = envelopeFor(event);
  const revalidated = revalidatedEnvelopeCandidate(envelope);

  assert.deepEqual(revalidated, envelope.candidate);
});

test('a forged profile envelope is rejected', () => {
  const envelope = captureEnvelopeFor({
    version: 1,
    kind: 'profile',
    purpose: 'explicit-retain',
    retention: 'durable',
    evidence: 'explicit',
    confidence: 'high',
    text: '随便一句与画像无关的话',
    source: 'tool',
    key: 'communication.language',
    namespace: 'global',
    reasonCode: 'explicit-cross-task-language',
  });

  assert.throws(() => revalidatedEnvelopeCandidate(envelope), /not reproducible from discovery/u);
});

test('a forged structured finding with an inflated classification is rejected', () => {
  const [candidate] = discoverMemoryCandidates({
    source: 'tool',
    text: '',
    structured: {
      kind: 'finding',
      conclusion: 'The lock ordering causes the deadlock.',
      evidence: ['Reproduced with two concurrent writers.'],
      sourceRefs: ['file:src/locking/memory-lock.ts'],
    },
  });
  assert.ok(candidate);

  assert.throws(
    () =>
      revalidatedEnvelopeCandidate(
        captureEnvelopeFor({ ...candidate, confidence: 'high', evidence: 'explicit' }),
      ),
    /not reproducible from discovery/u,
  );
});

test('a forged project input claiming global containment is rejected', () => {
  const [candidate] = discoverMemoryCandidates({
    source: 'chat',
    text: '这个仓库以后所有变更都先跑定向测试',
  });
  assert.ok(candidate);

  assert.throws(
    () => revalidatedEnvelopeCandidate(captureEnvelopeFor({ ...candidate, namespace: 'global' })),
    /not reproducible from discovery/u,
  );
});
