import assert from 'node:assert/strict';
import { readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'vitest';
import { bulkSeedDocuments, storageFixture } from '../../../../__tests__/helpers/memory-storage.js';
import { storageCheck } from '../check/storage-check.js';
import { documentContentDigest, renderBodyDocument } from '../memory-digest.js';

/**
 * `memory check` (storageCheck) must page every per-document stage and the
 * content-tree known set with the same bounded keyset walk used by the
 * aggregate consistency check. A 10 001-document store sits one row beyond the
 * 10 000-row check budget: the walk must disclose the exhausted budget as an
 * explicit incomplete issue (never a fake `valid:true`), must not flag the
 * unexamined document's body as a false orphan, and must still detect defects on
 * deep examined rows. The check stays strictly read-only.
 */
function rawDb(fixture: ReturnType<typeof storageFixture>): DatabaseSync {
  return new DatabaseSync(join(fixture.memoryRoot, 'metadata.sqlite'));
}

function seedBeyondBudget(fixture: ReturnType<typeof storageFixture>) {
  // One active document keeps the Core projection small; the rest are archived
  // but must still be covered by the per-document check walk.
  return bulkSeedDocuments(fixture, 10_001, (index) =>
    index === 0 ? { status: 'active' } : { status: 'archived' },
  );
}

function incompleteIssue(report: ReturnType<typeof storageCheck>): string | undefined {
  return report.issues.find((issue) => /incomplete/i.test(issue) && /10000\/10001/u.test(issue));
}

test('storageCheck discloses an exhausted document budget as incomplete, never valid (10001 healthy)', {
  timeout: 120_000,
}, () => {
  const fixture = storageFixture();
  seedBeyondBudget(fixture);
  const before = readdirSync(fixture.memoryRoot, { recursive: true, encoding: 'utf8' })
    .filter((name) => !name.endsWith('-wal') && !name.endsWith('-shm'))
    .sort();
  const report = storageCheck(fixture.memoryRoot);
  assert.equal(report.totalDocuments, 10_001);
  assert.equal(report.valid, false);
  assert.ok(incompleteIssue(report), 'an exhausted check budget must be disclosed as incomplete');
  const bodyCheck = report.checks.find((check) => check.id === 'db-body-identity');
  assert.equal(bodyCheck?.status, 'failed');
  // The unexamined 10001st body is present on disk; a partial known set must not
  // mislabel it as orphan content.
  assert.equal(
    report.issues.some((issue) => issue.startsWith('orphan content')),
    false,
  );
  // Strictly read-only.
  assert.deepEqual(
    readdirSync(fixture.memoryRoot, { recursive: true, encoding: 'utf8' })
      .filter((name) => !name.endsWith('-wal') && !name.endsWith('-shm'))
      .sort(),
    before,
  );
});

test('storageCheck does not fake valid when the last (10001st) body is missing', {
  timeout: 120_000,
}, () => {
  const fixture = storageFixture();
  const inputs = seedBeyondBudget(fixture);
  const last = inputs[10_000];
  assert.ok(last);
  rmSync(join(fixture.memoryRoot, last.metadata.bodyPath));
  const report = storageCheck(fixture.memoryRoot);
  assert.equal(report.valid, false);
  assert.ok(
    incompleteIssue(report),
    'the unexamined tail must fail closed via incomplete coverage',
  );
  assert.equal(
    report.issues.some((issue) => issue.startsWith('orphan content')),
    false,
  );
});

test('storageCheck still detects digest drift on a deep examined row of a 10001 store', {
  timeout: 120_000,
}, () => {
  const fixture = storageFixture();
  const inputs = seedBeyondBudget(fixture);
  // Index 9999 is the last row inside the 10 000 budget, far beyond the first
  // 256-row page; the keyset walk must reach and verify it.
  const deep = inputs[9_999];
  assert.ok(deep);
  writeFileSync(
    join(fixture.memoryRoot, deep.metadata.bodyPath),
    renderBodyDocument(deep.metadata.memoryId, '# tampered\n'),
    { mode: 0o600 },
  );
  const report = storageCheck(fixture.memoryRoot);
  assert.equal(report.valid, false);
  assert.ok(
    report.issues.some(
      (issue) => issue.includes('contentDigest mismatch') && issue.includes(deep.metadata.bodyPath),
    ),
    'deep digest drift must be detected by the paginated per-document check',
  );
  assert.ok(incompleteIssue(report));
});

test('storageCheck still detects a secret on a deep examined row of a 10001 store', {
  timeout: 120_000,
}, () => {
  const fixture = storageFixture();
  const inputs = seedBeyondBudget(fixture);
  const deep = inputs[9_999];
  assert.ok(deep);
  // Split so the test source itself does not carry a literal secret marker.
  const pem = ['-----BEGIN', 'DSA PRIVATE KEY-----'].join(' ');
  const secretBody = `${deep.body}${pem}\n`;
  const digest = documentContentDigest(
    { ...deep.metadata, revision: 1, contentDigest: '' },
    secretBody,
  );
  writeFileSync(
    join(fixture.memoryRoot, deep.metadata.bodyPath),
    renderBodyDocument(deep.metadata.memoryId, secretBody),
    { mode: 0o600 },
  );
  const db = rawDb(fixture);
  db.prepare('UPDATE memory_documents SET content_digest = ? WHERE memory_id = ?').run(
    digest,
    deep.metadata.memoryId,
  );
  db.close();
  const report = storageCheck(fixture.memoryRoot);
  assert.equal(report.valid, false);
  assert.ok(
    report.issues.some(
      (issue) => issue.startsWith('secret-detected') && issue.includes(deep.metadata.bodyPath),
    ),
    'deep secret material must be detected by the paginated secret scan',
  );
  assert.ok(incompleteIssue(report));
});
