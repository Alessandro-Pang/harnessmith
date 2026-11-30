import assert from 'node:assert/strict';
import { test } from 'vitest';
import {
  type StorageFixture,
  storageFixture,
  testDocument,
} from '../../../../__tests__/helpers/memory-storage.js';
import {
  bodySemanticDigest,
  conclusionSemanticDigest,
  documentContentDigest,
  type MemoryDocumentMetadata,
} from '../../storage/memory-digest.js';
import { withImmediateTransaction } from '../../storage/storage-db.js';
import { upsertDocumentRow } from '../../storage/storage-rows.js';
import { withStorageTransaction } from '../../storage/storage-transaction.js';
import { runCapturePipeline } from '../capture-pipeline.js';

const newer = '2026-11-29T00:00:00.000Z';
const older = '2026-11-28T00:00:00.000Z';

type SeedOverrides = Partial<MemoryDocumentMetadata>;

function seed(fixture: StorageFixture, specs: SeedOverrides[]): void {
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ db }) => {
    withImmediateTransaction(db, () => {
      for (const overrides of specs) {
        const input = testDocument(fixture.namespace, overrides);
        upsertDocumentRow(db, {
          ...input.metadata,
          revision: 1,
          contentDigest: documentContentDigest({ ...input.metadata, revision: 1 }, input.body),
        });
      }
    });
  });
}

function newerFiller(count: number): SeedOverrides[] {
  return Array.from({ length: count }, (_, index) => ({
    title: `Filler ${index}`,
    updatedAt: newer,
  }));
}

function documentCount(fixture: StorageFixture): number {
  return withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ db }) => {
    const row = db.prepare('SELECT COUNT(*) AS total FROM memory_documents').get() as {
      total: number;
    };
    return row.total;
  });
}

test('finding duplicate beyond the 256-row ranking window is still no-new-information', () => {
  const fixture = storageFixture();
  const conclusion = 'The dedup target conclusion beyond the ranking window.';
  seed(fixture, [
    ...newerFiller(256),
    {
      title: 'Dedup target',
      status: 'proposed',
      updatedAt: older,
      semanticDigest: conclusionSemanticDigest('finding', conclusion),
    },
  ]);
  const result = runCapturePipeline(fixture.runtime, fixture.projectRoot, {
    events: [
      {
        source: 'tool',
        text: '',
        structured: {
          kind: 'finding',
          conclusion,
          evidence: ['evidence'],
          sourceRefs: ['test:dedup-window'],
        },
      },
    ],
  });
  assert.equal(result.candidates[0]?.outcome, 'skipped');
  assert.equal(result.candidates[0]?.reasonCode, 'no-new-information');
  assert.equal(documentCount(fixture), 257);
});

test('experience duplicate beyond the 256-row ranking window is still no-new-information', () => {
  const fixture = storageFixture();
  const conclusion = 'The reusable failure beyond the ranking window.';
  seed(fixture, [
    ...newerFiller(256),
    {
      title: 'Dedup experience',
      status: 'proposed',
      updatedAt: older,
      semanticDigest: conclusionSemanticDigest('experience', conclusion),
    },
  ]);
  const result = runCapturePipeline(fixture.runtime, fixture.projectRoot, {
    events: [
      {
        source: 'tool',
        text: '',
        structured: {
          kind: 'experience',
          conclusion,
          evidence: ['evidence'],
          sourceRefs: ['test:dedup-window'],
        },
      },
    ],
  });
  assert.equal(result.candidates[0]?.outcome, 'skipped');
  assert.equal(result.candidates[0]?.reasonCode, 'no-new-information');
  assert.equal(documentCount(fixture), 257);
});

test('input duplicate beyond the 256-row ranking window is still no-new-information', () => {
  const fixture = storageFixture();
  const text = '这个仓库以后所有变更都先跑定向测试';
  seed(fixture, [
    ...newerFiller(256),
    {
      type: 'input',
      kind: 'input',
      status: 'proposed',
      retention: 'durable',
      title: 'Dedup input',
      updatedAt: older,
      semanticDigest: bodySemanticDigest('input', text),
    },
  ]);
  const result = runCapturePipeline(fixture.runtime, fixture.projectRoot, {
    events: [{ source: 'chat', text }],
  });
  assert.equal(result.candidates[0]?.outcome, 'skipped');
  assert.equal(result.candidates[0]?.reasonCode, 'no-new-information');
  assert.equal(documentCount(fixture), 257);
});

test('multiple rows sharing one semantic digest fail closed instead of guessing', () => {
  const fixture = storageFixture();
  const conclusion = 'Ambiguous duplicate conclusion.';
  const digest = conclusionSemanticDigest('finding', conclusion);
  seed(fixture, [
    { title: 'Duplicate A', status: 'proposed', updatedAt: newer, semanticDigest: digest },
    { title: 'Duplicate B', status: 'proposed', updatedAt: older, semanticDigest: digest },
  ]);
  const result = runCapturePipeline(fixture.runtime, fixture.projectRoot, {
    events: [
      {
        source: 'tool',
        text: '',
        structured: {
          kind: 'finding',
          conclusion,
          evidence: ['evidence'],
          sourceRefs: ['test:dedup-ambiguity'],
        },
      },
    ],
  });
  assert.equal(result.candidates[0]?.outcome, 'failed');
  assert.equal(result.candidates[0]?.reasonCode, 'storage-inconsistent');
  assert.equal(documentCount(fixture), 2);
});

test('deny-disclosure rows never satisfy automatic capture dedup', () => {
  const fixture = storageFixture();
  const conclusion = 'Denied source conclusion.';
  seed(fixture, [
    {
      title: 'Denied row',
      disclosure: 'deny',
      status: 'proposed',
      semanticDigest: conclusionSemanticDigest('finding', conclusion),
    },
  ]);
  const result = runCapturePipeline(fixture.runtime, fixture.projectRoot, {
    events: [
      {
        source: 'tool',
        text: '',
        structured: {
          kind: 'finding',
          conclusion,
          evidence: ['evidence'],
          sourceRefs: ['test:dedup-deny'],
        },
      },
    ],
  });
  assert.equal(result.candidates[0]?.outcome, 'proposed');
  assert.equal(documentCount(fixture), 2);
});
