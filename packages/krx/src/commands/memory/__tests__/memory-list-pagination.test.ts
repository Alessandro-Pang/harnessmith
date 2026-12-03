import assert from 'node:assert/strict';
import { test } from 'vitest';
import { capturedIo, elementAt } from '../../../__tests__/helpers/harness.js';
import {
  globalStorageFixture,
  storageFixture,
  testDocument,
} from '../../../__tests__/helpers/memory-storage.js';
import { runCli } from '../../../cli.js';
import { writeGlobalShared } from '../../../lib/memory/shared/global-shared-writer.js';
import { withStorageTransaction } from '../../../lib/memory/storage/storage-transaction.js';
import { writeValidatedDocument } from '../../../lib/memory/storage/write/write-validated.js';
import { memoryList } from '../memory.js';

function seed(fixture: ReturnType<typeof storageFixture>, count: number): string[] {
  const ids: string[] = [];
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db, now }) => {
    for (let index = 0; index < count; index += 1) {
      const input = testDocument(fixture.namespace, { title: `Doc ${index}` });
      writeValidatedDocument(root, db, input, { now });
      ids.push(input.metadata.memoryId);
    }
  });
  return ids;
}

test('memory list reports total/returned/truncated/nextCursor instead of silent truncation', () => {
  const fixture = storageFixture();
  seed(fixture, 3);
  const io = capturedIo();
  const report = memoryList(fixture.runtime, fixture.projectRoot, io, { json: true });
  assert.equal(report.total, 3);
  assert.equal(report.returned, 3);
  assert.equal(report.truncated, false);
  assert.equal(report.nextCursor, null);
  assert.equal(report.documents.length, 3);
});

test('memory list paginates with a stable cursor and never drops or duplicates rows', () => {
  const fixture = storageFixture();
  const ids = seed(fixture, 5);
  const first = memoryList(fixture.runtime, fixture.projectRoot, capturedIo(), { limit: 2 });
  assert.equal(first.total, 5);
  assert.equal(first.returned, 2);
  assert.equal(first.truncated, true);
  assert.ok(first.nextCursor);
  const second = memoryList(fixture.runtime, fixture.projectRoot, capturedIo(), {
    limit: 2,
    cursor: first.nextCursor ?? undefined,
  });
  assert.equal(second.returned, 2);
  assert.equal(second.truncated, true);
  assert.ok(second.nextCursor);
  const third = memoryList(fixture.runtime, fixture.projectRoot, capturedIo(), {
    limit: 2,
    cursor: second.nextCursor,
  });
  assert.equal(third.returned, 1);
  assert.equal(third.truncated, false);
  assert.equal(third.nextCursor, null);
  const seen = [...first.documents, ...second.documents, ...third.documents].map((d) => d.path);
  assert.equal(new Set(seen).size, 5);
  assert.equal(seen.length, 5);
  assert.ok(ids.length === 5);
});

test('memory list shared scope is a global:shared namespace filter', () => {
  const { runtime } = globalStorageFixture();
  writeGlobalShared(
    runtime,
    {
      kind: 'finding',
      title: 'Shared lesson',
      conclusion: 'Use the bounded query path.',
      rationale: 'Unbounded scans exhaust budgets.',
      application: 'Always add LIMIT.',
      evidence: ['Measured on the fixture store.'],
      sourceRefs: ['file:packages/krx/src/lib/memory/storage/storage-query.ts'],
      sourceProject: 'harnessmith',
    },
    capturedIo(),
  );
  const shared = memoryList(runtime, 'shared', capturedIo(), {});
  assert.equal(shared.total, 1);
  assert.equal(shared.documents.length, 1);
  assert.ok(shared.documents[0]?.path.includes('global-shared'));
  const global = memoryList(runtime, 'global', capturedIo(), {});
  assert.equal(global.total, 1);
});

test('memory list CLI exposes limit/cursor and the truncation contract as JSON', () => {
  const fixture = storageFixture();
  seed(fixture, 3);
  const io = capturedIo();
  assert.equal(
    runCli(['memory', 'list', fixture.projectRoot, '--limit', '2', '--json'], {
      runtime: fixture.runtime,
      io,
    }),
    0,
  );
  const report = JSON.parse(elementAt(io.logs, 0));
  assert.equal(report.total, 3);
  assert.equal(report.returned, 2);
  assert.equal(report.truncated, true);
  assert.ok(report.nextCursor);
  const nextIo = capturedIo();
  runCli(
    [
      'memory',
      'list',
      fixture.projectRoot,
      '--limit',
      '2',
      '--cursor',
      report.nextCursor,
      '--json',
    ],
    { runtime: fixture.runtime, io: nextIo },
  );
  const next = JSON.parse(elementAt(nextIo.logs, 0));
  assert.equal(next.returned, 1);
  assert.equal(next.truncated, false);
});
