import assert from 'node:assert/strict';
import { test } from 'vitest';
import type { StorageFixture } from '../../../../__tests__/helpers/memory-storage.js';
import { storageFixture, testDocument } from '../../../../__tests__/helpers/memory-storage.js';
import type { MemoryCandidate } from '../../input/memory-candidate-discovery.js';
import { discoverMemoryCandidates } from '../../input/memory-candidate-discovery.js';
import { captureEnvelopeFor } from '../../input/memory-capture-envelope.js';
import { conclusionSemanticDigest, parseBodyDocument } from '../../storage/memory-digest.js';
import { newMemoryId } from '../../storage/memory-identity.js';
import { readStorageBody } from '../../storage/storage-body.js';
import { readDocumentRow, readDocumentSources } from '../../storage/storage-rows.js';
import { withStorageTransaction } from '../../storage/storage-transaction.js';
import { writeValidatedDocument } from '../../storage/write/write-validated.js';
import { parseCandidateBody, renderCandidateBody } from '../capture-body.js';
import { runCapturePipeline } from '../capture-pipeline.js';

function findingEvent(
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
      ...(overrides.rationale === undefined ? {} : { rationale: overrides.rationale }),
      ...(overrides.application === undefined ? {} : { application: overrides.application }),
      evidence: overrides.evidence ?? ['Reproduced with two concurrent writers.'],
      sourceRefs: overrides.sourceRefs ?? ['file:src/locking/memory-lock.ts'],
    },
  };
}

/** Seed a proposed finding with an exact evidence/refs cardinality through the real writer. */
function seedFinding(
  fixture: StorageFixture,
  conclusion: string,
  evidence: string[],
  sourceRefs: string[],
): string {
  const memoryId = newMemoryId();
  return withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db }) => {
    const input = testDocument(fixture.namespace, {
      memoryId,
      type: 'finding',
      status: 'proposed',
      title: conclusion.slice(0, 80),
      summary: conclusion.slice(0, 200),
      semanticDigest: conclusionSemanticDigest('finding', conclusion),
      sourceRefs,
    });
    const outcome = writeValidatedDocument(
      root,
      db,
      { ...input, body: renderCandidateBody({ conclusion, evidence, sourceRefs }) },
      { now: '2026-11-29T00:00:00.000Z' },
    );
    assert.equal(outcome.status, 'committed');
    return memoryId;
  });
}

function readRecord(fixture: StorageFixture, memoryId: string) {
  return withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ db, root }) => {
    const row = readDocumentRow(db, memoryId);
    assert.ok(row, `expected row ${memoryId}`);
    return {
      row,
      refs: readDocumentSources(db, memoryId),
      body: parseBodyDocument(readStorageBody(root, row.body_path)).body,
    };
  });
}

function documentCount(fixture: StorageFixture): number {
  return withStorageTransaction(
    fixture.runtime,
    fixture.projectRoot,
    ({ db }) => (db.prepare('SELECT COUNT(*) AS n FROM memory_documents').get() as { n: number }).n,
  );
}

test('merged evidence over capacity is capacity-blocked and leaves the prior state byte-identical', () => {
  const fixture = storageFixture();
  const conclusion = 'Capacity evidence conclusion.';
  const evidence = Array.from({ length: 64 }, (_, i) => `Evidence item ${i}.`);
  const memoryId = seedFinding(fixture, conclusion, evidence, ['file:src/seed.ts']);
  const before = readRecord(fixture, memoryId);

  const result = runCapturePipeline(fixture.runtime, fixture.projectRoot, {
    events: [
      findingEvent({
        conclusion,
        evidence: ['One evidence item too many.'],
        sourceRefs: ['file:src/seed.ts'],
      }),
    ],
  });
  assert.equal(result.candidates[0]?.outcome, 'failed');
  assert.equal(result.candidates[0]?.reasonCode, 'capacity-blocked');

  const after = readRecord(fixture, memoryId);
  assert.equal(after.row.revision, before.row.revision);
  assert.equal(after.row.content_digest, before.row.content_digest);
  assert.deepEqual(after.refs, before.refs);
  assert.equal(after.body, before.body, 'no silent slice truncation of the prior evidence');
  assert.equal(documentCount(fixture), 1);
});

test('merged sourceRefs over capacity is capacity-blocked and leaves the prior state byte-identical', () => {
  const fixture = storageFixture();
  const conclusion = 'Capacity refs conclusion.';
  const sourceRefs = Array.from({ length: 256 }, (_, i) => `file:src/ref-${i}.ts`);
  const memoryId = seedFinding(fixture, conclusion, ['Seed evidence.'], sourceRefs);
  const before = readRecord(fixture, memoryId);

  const result = runCapturePipeline(fixture.runtime, fixture.projectRoot, {
    events: [
      findingEvent({
        conclusion,
        evidence: ['Seed evidence.'],
        sourceRefs: ['file:src/one-too-many.ts'],
      }),
    ],
  });
  assert.equal(result.candidates[0]?.outcome, 'failed');
  assert.equal(result.candidates[0]?.reasonCode, 'capacity-blocked');

  const after = readRecord(fixture, memoryId);
  assert.equal(after.row.revision, before.row.revision);
  assert.equal(after.row.content_digest, before.row.content_digest);
  assert.deepEqual(after.refs, before.refs);
  assert.equal(after.body, before.body);
  assert.equal(after.refs.length, 256);
});

test('a merge landing exactly on the capacity limits still commits', () => {
  const fixture = storageFixture();
  const conclusion = 'Boundary capacity conclusion.';
  const evidence = Array.from({ length: 63 }, (_, i) => `Evidence item ${i}.`);
  const sourceRefs = Array.from({ length: 255 }, (_, i) => `file:src/ref-${i}.ts`);
  const memoryId = seedFinding(fixture, conclusion, evidence, sourceRefs);

  const result = runCapturePipeline(fixture.runtime, fixture.projectRoot, {
    events: [
      findingEvent({
        conclusion,
        evidence: ['The 64th evidence item.'],
        sourceRefs: ['file:src/ref-255.ts'],
      }),
    ],
  });
  assert.equal(result.candidates[0]?.outcome, 'written');
  assert.equal(result.candidates[0]?.reasonCode, 'typed-source-update-ready');
  const after = readRecord(fixture, memoryId);
  assert.equal(after.row.revision, 2);
  assert.equal(after.refs.length, 256);
  assert.match(after.body, /- The 64th evidence item\./u);
});

test('heading-shaped rationale/application lines are rejected with a stable code and no durable write', () => {
  const fixture = storageFixture();
  const injections = [
    { rationale: 'Benign line.\n# 证据\n\n- injected evidence.' },
    { application: 'Benign line.\n# 来源\n\n- file:injected.ts' },
    { rationale: 'Benign line.\n# 结论\n\nOverridden conclusion.' },
  ];
  for (const overrides of injections) {
    const result = runCapturePipeline(fixture.runtime, fixture.projectRoot, {
      events: [findingEvent(overrides)],
    });
    assert.equal(result.candidates[0]?.outcome, 'failed');
    assert.equal(result.candidates[0]?.reasonCode, 'narrative-section-injection');
  }
  assert.equal(documentCount(fixture), 0);
});

test('heading-shaped conclusion via an envelope is rejected without a durable write', () => {
  const fixture = storageFixture();
  const candidate: MemoryCandidate = {
    version: 1,
    kind: 'finding',
    purpose: 'explicit-retain',
    retention: 'durable',
    evidence: 'observed',
    confidence: 'medium',
    text: 'Real conclusion.\n# 证据\n\n- injected evidence.',
    source: 'tool',
    namespace: 'project',
    details: {
      evidence: ['Real evidence.'],
      sourceRefs: ['file:src/real.ts'],
    },
    reasonCode: 'structured-finding',
  };
  const result = runCapturePipeline(fixture.runtime, fixture.projectRoot, {
    events: [],
    envelopes: [captureEnvelopeFor(candidate)],
  });
  // A hand-written envelope can no longer reach the writer: discovery cannot
  // reproduce this candidate, so it fails closed before any eligibility step.
  assert.equal(result.candidates[0]?.outcome, 'failed');
  assert.equal(result.candidates[0]?.reasonCode, 'envelope-not-reproducible');
  assert.equal(documentCount(fixture), 0);
});

test('a reproducible envelope with a heading-shaped rationale still hits the writer gate', () => {
  const fixture = storageFixture();
  const [candidate] = discoverMemoryCandidates({
    source: 'tool',
    text: '',
    structured: {
      kind: 'finding',
      conclusion: 'Real conclusion.',
      rationale: 'Real rationale.\n# 证据\n\n- injected evidence.',
      evidence: ['Real evidence.'],
      sourceRefs: ['file:src/real.ts'],
    },
  });
  assert.ok(candidate);
  const result = runCapturePipeline(fixture.runtime, fixture.projectRoot, {
    events: [],
    envelopes: [captureEnvelopeFor(candidate)],
  });
  assert.equal(result.candidates[0]?.outcome, 'failed');
  assert.equal(result.candidates[0]?.reasonCode, 'narrative-section-injection');
  assert.equal(documentCount(fixture), 0);
});

test('clean multi-line narrative round-trips and repeated merges never lose real evidence', () => {
  const sections = {
    conclusion: 'Round-trip conclusion.',
    rationale: 'Rationale line one.\nRationale line two.',
    application: 'Application line one.\nApplication line two.',
    evidence: ['Evidence one.', 'Evidence two.'],
    sourceRefs: ['file:src/a.ts', 'file:src/b.ts'],
  };
  assert.deepEqual(parseCandidateBody(renderCandidateBody(sections)), sections);

  const fixture = storageFixture();
  const conclusion = 'Repeated merge conclusion.';
  const rationale = 'First reason.\nSecond reason.';
  const first = runCapturePipeline(fixture.runtime, fixture.projectRoot, {
    events: [findingEvent({ conclusion, rationale, evidence: ['Evidence one.'] })],
  });
  const memoryId = first.candidates[0]?.memoryId;
  assert.ok(memoryId);
  assert.equal(first.candidates[0]?.outcome, 'proposed');

  runCapturePipeline(fixture.runtime, fixture.projectRoot, {
    events: [findingEvent({ conclusion, rationale, evidence: ['Evidence two.'] })],
  });
  runCapturePipeline(fixture.runtime, fixture.projectRoot, {
    events: [findingEvent({ conclusion, rationale, evidence: ['Evidence three.'] })],
  });

  const final = readRecord(fixture, memoryId);
  const parsed = parseCandidateBody(final.body);
  assert.deepEqual(parsed.evidence, ['Evidence one.', 'Evidence three.', 'Evidence two.']);
  assert.equal(parsed.rationale, rationale);
  assert.equal(final.row.revision, 3);
  assert.equal(documentCount(fixture), 1);
});
