import assert from 'node:assert/strict';
import { test } from 'vitest';
import type { StorageFixture } from '../../../../__tests__/helpers/memory-storage.js';
import { storageFixture, testDocument } from '../../../../__tests__/helpers/memory-storage.js';
import { discoverMemoryCandidates } from '../../input/memory-candidate-discovery.js';
import { sha256Text } from '../../storage/canonical-json.js';
import { conclusionSemanticDigest, parseBodyDocument } from '../../storage/memory-digest.js';
import { newMemoryId } from '../../storage/memory-identity.js';
import { readStorageBody } from '../../storage/storage-body.js';
import {
  metadataWithSources,
  readDocumentRow,
  readDocumentSources,
  upsertDocumentRow,
} from '../../storage/storage-rows.js';
import { withStorageTransaction } from '../../storage/storage-transaction.js';
import { writeValidatedDocument } from '../../storage/write/write-validated.js';
import { renderCandidateBody } from '../capture-body.js';
import { runCapturePipeline } from '../capture-pipeline.js';
import { candidateSemanticDigest, candidateTarget, existingMatchFor } from '../capture-stage.js';
import { writeCandidateRecord } from '../capture-writer.js';

function findingEvent(
  overrides: { conclusion?: string; evidence?: string[]; sourceRefs?: string[] } = {},
) {
  return {
    source: 'tool' as const,
    text: '',
    structured: {
      kind: 'finding' as const,
      conclusion: overrides.conclusion ?? 'The lock ordering causes the deadlock.',
      evidence: overrides.evidence ?? ['Reproduced with two concurrent writers.'],
      sourceRefs: overrides.sourceRefs ?? ['file:src/locking/memory-lock.ts'],
    },
  };
}

/** DB-only filler rows with a newer updated_at; the dedupe path never reads bodies. */
function seedNewerFillers(fixture: StorageFixture, count: number): void {
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ db }) => {
    for (let i = 0; i < count; i += 1) {
      const memoryId = newMemoryId();
      const base = testDocument(fixture.namespace, {
        memoryId,
        title: `Filler ${i}`,
        summary: `Filler ${i}`,
        updatedAt: '2027-01-01T00:00:00.000Z',
        semanticDigest: conclusionSemanticDigest('finding', `Filler conclusion ${i}`),
      }).metadata;
      upsertDocumentRow(db, { ...base, revision: 1, contentDigest: sha256Text(`filler-${i}`) });
    }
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

test('source-update CAS uses match-time revision: a concurrent update conflicts, never overwrites', () => {
  const fixture = storageFixture();
  const first = runCapturePipeline(fixture.runtime, fixture.projectRoot, {
    events: [findingEvent()],
  });
  const memoryId = first.candidates[0]?.memoryId;
  assert.ok(memoryId);

  const candidate = discoverMemoryCandidates(
    findingEvent({ evidence: ['New independent trace.'], sourceRefs: ['file:src/locking/new.ts'] }),
  )[0];
  assert.ok(candidate);
  const semanticDigest = candidateSemanticDigest(candidate);
  const { scope, rootInitialized } = candidateTarget(
    fixture.runtime,
    fixture.projectRoot,
    candidate,
  );
  const match = existingMatchFor(
    fixture.runtime,
    fixture.projectRoot,
    candidate,
    scope,
    rootInitialized,
    semanticDigest,
  );
  assert.equal(match.kind, 'source-update');
  assert.equal(match.revision, 1);
  assert.equal(match.semanticDigest, semanticDigest);

  // A concurrent writer advances the record to revision 2 after the match.
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db }) => {
    const row = readDocumentRow(db, memoryId);
    assert.ok(row);
    const prior = metadataWithSources(db, row);
    const { contentDigest: _cd, revision: _rev, ...base } = prior;
    const outcome = writeValidatedDocument(
      root,
      db,
      {
        metadata: { ...base, updatedAt: '2026-12-02T01:00:00.000Z' },
        body: renderCandidateBody({
          conclusion: candidate.text,
          evidence: ['Concurrent writer evidence.'],
          sourceRefs: prior.sourceRefs,
        }),
        expectedRevision: 1,
        writer: 'project',
      },
      { now: '2026-12-02T01:00:00.000Z' },
    );
    assert.equal(outcome.status, 'committed');
  });

  // The stale match must conflict instead of CASing against the freshly read revision.
  assert.throws(
    () =>
      writeCandidateRecord(
        fixture.runtime,
        fixture.projectRoot,
        candidate,
        fixture.namespace,
        semanticDigest,
        '2026-12-02T02:00:00.000Z',
        match,
      ),
    (error: unknown) => (error as { code?: string }).code === 'conflict',
  );

  const afterConflict = readRecord(fixture, memoryId);
  assert.equal(
    afterConflict.row.revision,
    2,
    'conflicting merge leaves the concurrent state intact',
  );
  assert.match(afterConflict.body, /- Concurrent writer evidence\./u);
  assert.ok(!afterConflict.body.includes('New independent trace.'));

  // Re-discovery against the current state merges cleanly.
  const retry = runCapturePipeline(fixture.runtime, fixture.projectRoot, {
    events: [
      findingEvent({
        evidence: ['New independent trace.'],
        sourceRefs: ['file:src/locking/new.ts'],
      }),
    ],
  });
  assert.equal(retry.candidates[0]?.outcome, 'written');
  assert.equal(retry.candidates[0]?.reasonCode, 'typed-source-update-ready');
  assert.equal(retry.candidates[0]?.memoryId, memoryId);
  const merged = readRecord(fixture, memoryId);
  assert.equal(merged.row.revision, 3);
  assert.match(merged.body, /- Concurrent writer evidence\./u);
  assert.match(merged.body, /- New independent trace\./u);
});

test('source-update CAS also guards the match-time semanticDigest', () => {
  const fixture = storageFixture();
  const first = runCapturePipeline(fixture.runtime, fixture.projectRoot, {
    events: [findingEvent()],
  });
  const memoryId = first.candidates[0]?.memoryId;
  assert.ok(memoryId);
  const candidate = discoverMemoryCandidates(findingEvent({ evidence: ['Another trace.'] }))[0];
  assert.ok(candidate);
  const semanticDigest = candidateSemanticDigest(candidate);
  const { scope, rootInitialized } = candidateTarget(
    fixture.runtime,
    fixture.projectRoot,
    candidate,
  );
  const match = existingMatchFor(
    fixture.runtime,
    fixture.projectRoot,
    candidate,
    scope,
    rootInitialized,
    semanticDigest,
  );
  assert.equal(match.kind, 'source-update');
  const before = readRecord(fixture, memoryId);

  // Revision still matches, but the semantic identity drifted: fail closed.
  assert.throws(
    () =>
      writeCandidateRecord(
        fixture.runtime,
        fixture.projectRoot,
        candidate,
        fixture.namespace,
        semanticDigest,
        '2026-12-02T02:00:00.000Z',
        { ...match, semanticDigest: 'sha256:drifted' },
      ),
    (error: unknown) => (error as { code?: string }).code === 'conflict',
  );
  const after = readRecord(fixture, memoryId);
  assert.equal(after.row.revision, before.row.revision);
  assert.equal(after.row.content_digest, before.row.content_digest);
  assert.equal(after.body, before.body);
});

test('semantic dedupe finds an older match beyond the newest-256 window (256+ documents)', () => {
  const fixture = storageFixture();
  const first = runCapturePipeline(fixture.runtime, fixture.projectRoot, {
    events: [findingEvent()],
  });
  const memoryId = first.candidates[0]?.memoryId;
  assert.ok(memoryId);
  const digest = conclusionSemanticDigest('finding', 'The lock ordering causes the deadlock.');
  seedNewerFillers(fixture, 260);

  const second = runCapturePipeline(fixture.runtime, fixture.projectRoot, {
    events: [findingEvent({ evidence: ['Confirmed after many newer documents.'] })],
  });
  assert.equal(second.candidates[0]?.outcome, 'written');
  assert.equal(second.candidates[0]?.reasonCode, 'typed-source-update-ready');
  assert.equal(
    second.candidates[0]?.memoryId,
    memoryId,
    'merges into the older record, not a duplicate',
  );

  const matches = withStorageTransaction(
    fixture.runtime,
    fixture.projectRoot,
    ({ db }) =>
      db
        .prepare('SELECT memory_id FROM memory_documents WHERE semantic_digest = ?')
        .all(digest) as Array<{ memory_id: string }>,
  );
  assert.equal(matches.length, 1, 'no duplicate conclusion record outside the window');
  const merged = readRecord(fixture, memoryId);
  assert.match(merged.body, /- Confirmed after many newer documents\./u);
  assert.match(merged.body, /- Reproduced with two concurrent writers\./u);
});
