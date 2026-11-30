import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import {
  type StorageFixture,
  storageFixture,
  testDocument,
} from '../../../__tests__/helpers/memory-storage.js';
import { withStorageTransaction } from '../../memory/storage/storage-transaction.js';
import { writeValidatedDocument } from '../../memory/storage/write/write-validated.js';
import { memorySearchCacheKey, memorySearchIndexPath } from '../memory/memory-search-contract.js';
import { searchMemoryStorage } from '../memory-search.js';

function writeDoc(fixture: StorageFixture, body: string): string {
  const input = testDocument(fixture.namespace, {}, body);
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db, now }) =>
    writeValidatedDocument(root, db, input, { now }),
  );
  return input.metadata.memoryId;
}

function bodyPath(fixture: StorageFixture, memoryId: string): string {
  return join(fixture.memoryRoot, 'content', `project-${fixture.projectId}`, `${memoryId}.md`);
}

function projectKey(fixture: StorageFixture): string {
  return memorySearchCacheKey({
    rootKind: 'project',
    namespaces: [fixture.namespace],
    disclosures: ['project', 'shared'],
    relevancePolicy: 'auto-inject',
  });
}

test('scan refuses tampered bodies and reports them inconclusive, never as matches', () => {
  const fixture = storageFixture();
  const healthy = writeDoc(fixture, '# Healthy\n\nidentitymarker healthy\n');
  const tampered = writeDoc(fixture, '# Tampered\n\nidentitymarker tampered\n');
  // Append narrative content: the DB contentDigest no longer matches the body.
  writeFileSync(
    bodyPath(fixture, tampered),
    `${readFileSync(bodyPath(fixture, tampered), 'utf8')}injected\n`,
  );

  const report = searchMemoryStorage(fixture.runtime, fixture.projectRoot, 'identitymarker', {
    mode: 'scan',
  });
  assert.deepEqual(
    report.matches.map((match) => match.memoryId),
    [healthy],
  );
  assert.deepEqual(report.inconclusive, [{ memoryId: tampered, reasonCode: 'body-inconsistent' }]);
  assert.equal(report.deletionCandidates.length, 0);
});

test('default auto search (no index) also refuses tampered bodies via the scan fallback', () => {
  const fixture = storageFixture();
  const healthy = writeDoc(fixture, '# Healthy\n\nautomarker healthy\n');
  const tampered = writeDoc(fixture, '# Tampered\n\nautomarker tampered\n');
  writeFileSync(
    bodyPath(fixture, tampered),
    `${readFileSync(bodyPath(fixture, tampered), 'utf8')}injected\n`,
  );

  const report = searchMemoryStorage(fixture.runtime, fixture.projectRoot, 'automarker');
  assert.equal(report.retrieval.usedMode, 'scan');
  assert.deepEqual(
    report.matches.map((match) => match.memoryId),
    [healthy],
  );
  assert.ok(report.inconclusive.some((item) => item.memoryId === tampered));
});

test('a swapped frontmatter memoryId is an identity mismatch, not a match', () => {
  const fixture = storageFixture();
  const victim = writeDoc(fixture, '# Victim\n\nswapmarker victim\n');
  const other = writeDoc(fixture, '# Other\n\nswapmarker other\n');
  const victimBody = readFileSync(bodyPath(fixture, victim), 'utf8');
  writeFileSync(bodyPath(fixture, victim), victimBody.replace(victim, other));

  const report = searchMemoryStorage(fixture.runtime, fixture.projectRoot, 'swapmarker', {
    mode: 'scan',
  });
  assert.deepEqual(
    report.matches.map((match) => match.memoryId),
    [other],
  );
  assert.ok(
    report.inconclusive.some(
      (item) => item.memoryId === victim && item.reasonCode === 'body-inconsistent',
    ),
  );
});

test('a corrupt schema 2 body is inconclusive and never matched', () => {
  const fixture = storageFixture();
  const corrupt = writeDoc(fixture, '# Corrupt\n\ncorruptmarker body\n');
  writeFileSync(bodyPath(fixture, corrupt), '---\nschemaVersion: 1\n---\n\ncorruptmarker body\n');
  const report = searchMemoryStorage(fixture.runtime, fixture.projectRoot, 'corruptmarker', {
    mode: 'scan',
  });
  assert.equal(report.matches.length, 0);
  assert.deepEqual(report.inconclusive, [{ memoryId: corrupt, reasonCode: 'body-inconsistent' }]);
});

test('index refresh fails closed on a tampered body and preserves the previous snapshot', () => {
  const fixture = storageFixture();
  const memoryId = writeDoc(fixture, '# Refresh\n\nrefreshmarker body\n');
  searchMemoryStorage(fixture.runtime, fixture.projectRoot, 'refreshmarker', {
    refreshIndex: true,
  });
  const path = memorySearchIndexPath(fixture.runtime, projectKey(fixture));
  const snapshotBefore = readFileSync(path, 'utf8');

  writeFileSync(
    bodyPath(fixture, memoryId),
    `${readFileSync(bodyPath(fixture, memoryId), 'utf8')}injected\n`,
  );
  assert.throws(
    () =>
      searchMemoryStorage(fixture.runtime, fixture.projectRoot, 'refreshmarker', {
        refreshIndex: true,
      }),
    /identity\/digest verification/,
  );
  assert.equal(readFileSync(path, 'utf8'), snapshotBefore);
});

test('index refresh refuses a body whose frontmatter memoryId was swapped', () => {
  const fixture = storageFixture();
  const victim = writeDoc(fixture, '# Victim\n\nrefreshswap victim\n');
  const other = writeDoc(fixture, '# Other\n\nrefreshswap other\n');
  const path = memorySearchIndexPath(fixture.runtime, projectKey(fixture));
  const victimBody = readFileSync(bodyPath(fixture, victim), 'utf8');
  writeFileSync(bodyPath(fixture, victim), victimBody.replace(victim, other));
  assert.throws(
    () =>
      searchMemoryStorage(fixture.runtime, fixture.projectRoot, 'refreshswap', {
        refreshIndex: true,
      }),
    /identity\/digest verification/,
  );
  // No fresh index is written for the drifted corpus.
  assert.throws(() => readFileSync(path, 'utf8'), /ENOENT/);
});
