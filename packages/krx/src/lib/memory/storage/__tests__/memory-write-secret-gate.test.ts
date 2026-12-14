import assert from 'node:assert/strict';
import { test } from 'vitest';
import { storageFixture, testDocument } from '../../../../__tests__/helpers/memory-storage.js';
import { withStorageTransaction } from '../storage-transaction.js';
import { writeValidatedDocument } from '../write/write-validated.js';

const token = 'ghp_0123456789abcdefghij0123456789abcd';

function write(input: ReturnType<typeof testDocument>) {
  const fixture = storageFixture();
  return withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db, now }) =>
    writeValidatedDocument(root, db, input, { now }),
  );
}

test('a credential in relevance metadata is rejected before any write', () => {
  const fixture = storageFixture();
  const input = testDocument(fixture.namespace, {
    relevance: { paths: [`docs/${token}.md`], workstreams: [], sessions: [] },
  });

  assert.throws(() => write(input), /high-confidence secret/u);
});

test('a credential in sourceProject metadata is rejected before any write', () => {
  const fixture = storageFixture();
  const input = testDocument(fixture.namespace, { sourceProject: `project-${token}` });

  assert.throws(() => write(input), /high-confidence secret/u);
});

test('an ordinary document still commits', () => {
  const fixture = storageFixture();
  const input = testDocument(fixture.namespace);

  const outcome = write(input);

  assert.equal(outcome.status, 'committed');
  assert.equal(outcome.action, 'created');
});
