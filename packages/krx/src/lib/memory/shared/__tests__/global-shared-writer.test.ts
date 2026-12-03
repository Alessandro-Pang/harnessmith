import assert from 'node:assert/strict';
import { test } from 'vitest';
import { globalStorageFixture } from '../../../../__tests__/helpers/memory-storage.js';
import type { Io } from '../../../../types.js';
import { conclusionSemanticDigest } from '../../storage/memory-digest.js';
import { documentBodyPath, newMemoryId } from '../../storage/memory-identity.js';
import { withStorageTransaction } from '../../storage/storage-transaction.js';
import { writeValidatedDocument } from '../../storage/write/write-validated.js';
import { type SharedWriteOptions, writeGlobalShared } from '../global-shared-writer.js';

const quietIo: Io = { log() {}, error() {} };

function options(
  conclusion: string,
  overrides: Partial<SharedWriteOptions> = {},
): SharedWriteOptions {
  return {
    kind: 'finding',
    title: `Shared ${conclusion.slice(0, 40)}`,
    conclusion,
    rationale: 'Because the evidence supports it.',
    application: 'Apply it in the next review.',
    evidence: ['Observed in the fixture.'],
    sourceRefs: ['test:shared-fixture'],
    sourceProject: 'fixture-project',
    ...overrides,
  };
}

function documentCount(fixture: ReturnType<typeof globalStorageFixture>): number {
  return withStorageTransaction(fixture.runtime, 'global', ({ db }) => {
    const row = db.prepare('SELECT COUNT(*) AS total FROM memory_documents').get() as {
      total: number;
    };
    return row.total;
  });
}

test('semantic dedupe finds a matching shared document beyond the 256-row window', () => {
  const fixture = globalStorageFixture();
  const first = writeGlobalShared(fixture.runtime, options('Conclusion number 0'), quietIo);
  for (let index = 1; index < 260; index += 1) {
    writeGlobalShared(fixture.runtime, options(`Conclusion number ${index}`), quietIo);
  }
  assert.equal(documentCount(fixture), 260);
  // The oldest document sorts outside the bounded ranking window; the writer
  // must still dedupe by semanticDigest instead of creating a duplicate.
  const again = writeGlobalShared(
    fixture.runtime,
    options('Conclusion number 0', { title: 'Renewed title', evidence: ['New evidence.'] }),
    quietIo,
  );
  assert.equal(again.action, 'updated');
  assert.equal(again.memoryId, first.memoryId);
  assert.equal(documentCount(fixture), 260);
});

test('two matching rows outside the window are ambiguous, never a silent create', () => {
  const fixture = globalStorageFixture();
  const conclusion = 'Ambiguous shared conclusion';
  const semanticDigest = conclusionSemanticDigest('finding', conclusion);
  // Two consistent shared rows with the same semantic identity, created first
  // so they sort last (outside any 256-row ranking window).
  withStorageTransaction(fixture.runtime, 'global', ({ root, db, now }) => {
    for (let index = 0; index < 2; index += 1) {
      const memoryId = newMemoryId();
      writeValidatedDocument(
        root,
        db,
        {
          metadata: {
            schemaVersion: 2,
            memoryId,
            type: 'finding',
            kind: 'distilled',
            status: 'active',
            title: `Ambiguous ${index}`,
            summary: conclusion,
            namespace: 'global:shared',
            disclosure: 'shared',
            relevance: { paths: [], workstreams: [], sessions: [] },
            sourceProject: 'fixture-project',
            retention: 'durable',
            sourceRefs: ['test:shared-fixture'],
            createdAt: now,
            updatedAt: now,
            bodyPath: documentBodyPath('global:shared', memoryId),
            semanticDigest,
          },
          body: `# 结论\n\n${conclusion}\n`,
          writer: 'global-shared',
        },
        { now },
      );
    }
  });
  for (let index = 0; index < 258; index += 1) {
    writeGlobalShared(fixture.runtime, options(`Filler conclusion ${index}`), quietIo);
  }
  assert.equal(documentCount(fixture), 260);
  assert.throws(
    () => writeGlobalShared(fixture.runtime, options(conclusion), quietIo),
    /Ambiguous shared memory identity/,
  );
  assert.equal(documentCount(fixture), 260);
});
