import assert from 'node:assert/strict';
import { linkSync, mkdirSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'vitest';
import { renderBodyDocument } from '../lib/memory/storage/memory-digest.js';
import { storageCheck } from '../lib/memory/storage/storage-check.js';
import { withImmediateTransaction } from '../lib/memory/storage/storage-db.js';
import { withStorageTransaction } from '../lib/memory/storage/storage-transaction.js';
import { newOperationId, writeValidatedDocument } from '../lib/memory/storage/write-validated.js';
import { storageFixture, testDocument } from './helpers/memory-storage.js';

function write(fixture: ReturnType<typeof storageFixture>, input: ReturnType<typeof testDocument>) {
  return withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db, now }) =>
    writeValidatedDocument(root, db, input, { now }),
  );
}

function rawDb(fixture: ReturnType<typeof storageFixture>): DatabaseSync {
  return new DatabaseSync(join(fixture.memoryRoot, 'metadata.sqlite'));
}

test('check passes on a consistent root and is strictly read-only', () => {
  const fixture = storageFixture();
  write(fixture, testDocument(fixture.namespace));
  const before = readdirSync(fixture.memoryRoot, { recursive: true, encoding: 'utf8' })
    .filter((name) => !name.endsWith('-wal') && !name.endsWith('-shm'))
    .sort();
  const report = storageCheck(fixture.memoryRoot);
  assert.equal(report.valid, true);
  assert.equal(report.version, 2);
  assert.equal(report.storageState, 'managed');
  const ids = report.checks.map((check) => check.id);
  for (const expected of [
    'user-version',
    'sqlite-integrity',
    'foreign-keys',
    'schema-contract',
    'recovery-scene',
    'db-body-identity',
    'secret-scan',
    'content-tree',
    'core-reachability',
  ]) {
    assert.ok(ids.includes(expected), `missing check ${expected}`);
  }
  assert.deepEqual(
    readdirSync(fixture.memoryRoot, { recursive: true, encoding: 'utf8' })
      .filter((name) => !name.endsWith('-wal') && !name.endsWith('-shm'))
      .sort(),
    before,
  );
});

test('missing body, orphan content and digest drift are all reported', () => {
  const fixture = storageFixture();
  const input = testDocument(fixture.namespace);
  write(fixture, input);
  const bodyPath = join(fixture.memoryRoot, input.metadata.bodyPath);
  const original = renderBodyDocument(input.metadata.memoryId, input.body);

  rmSync(bodyPath);
  let report = storageCheck(fixture.memoryRoot);
  assert.equal(report.valid, false);
  assert.ok(report.issues.some((issue) => issue.startsWith('Missing memory body')));

  writeFileSync(bodyPath, original, { mode: 0o600 });
  const namespaceDir = join(fixture.memoryRoot, 'content', `project-${fixture.projectId}`);
  writeFileSync(join(namespaceDir, 'mem_ffffffffffffffffffffffffffffffff.md'), original, {
    mode: 0o600,
  });
  report = storageCheck(fixture.memoryRoot);
  assert.ok(report.issues.some((issue) => issue.startsWith('orphan content')));
  rmSync(join(namespaceDir, 'mem_ffffffffffffffffffffffffffffffff.md'));

  writeFileSync(bodyPath, renderBodyDocument(input.metadata.memoryId, '# tampered\n'), {
    mode: 0o600,
  });
  report = storageCheck(fixture.memoryRoot);
  assert.ok(report.issues.some((issue) => issue.includes('contentDigest mismatch')));

  const otherId = 'mem_eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee';
  writeFileSync(bodyPath, renderBodyDocument(otherId, input.body), { mode: 0o600 });
  report = storageCheck(fixture.memoryRoot);
  assert.ok(report.issues.some((issue) => issue.includes('identity mismatch')));
});

test('illegal links and unreachable Core entries fail the check', () => {
  const fixture = storageFixture();
  const input = testDocument(fixture.namespace);
  write(fixture, input);
  const db = rawDb(fixture);
  db.exec('PRAGMA foreign_keys = OFF');
  db.prepare(
    'INSERT INTO memory_links (source_memory_id, target_memory_id, relation) VALUES (?, ?, ?)',
  ).run(input.metadata.memoryId, 'mem_ffffffffffffffffffffffffffffffff', 'supersedes');
  db.close();
  let report = storageCheck(fixture.memoryRoot);
  assert.equal(report.valid, false);
  assert.ok(report.issues.some((issue) => issue.startsWith('illegal link')));

  const clean = rawDb(fixture);
  clean.prepare('DELETE FROM memory_links').run();
  clean.prepare('DELETE FROM core_entries WHERE memory_id = ?').run(input.metadata.memoryId);
  clean.close();
  report = storageCheck(fixture.memoryRoot);
  assert.ok(report.issues.some((issue) => issue.includes('not core-reachable')));
});

test('pending operations make check recovery-required without repairing anything', () => {
  const fixture = storageFixture();
  const input = testDocument(fixture.namespace);
  const operationId = newOperationId();
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ db, now }) => {
    withImmediateTransaction(db, () => {
      db.prepare(
        `INSERT INTO storage_operations (
          operation_id, phase, memory_id, namespace, body_path, staging_path, preimage_path,
          preimage_existed, content_digest, body_file_digest, expected_revision, created_at, updated_at
        ) VALUES (?, 'body-replaced', ?, ?, ?, ?, NULL, 0, ?, ?, NULL, ?, ?)`,
      ).run(
        operationId,
        input.metadata.memoryId,
        fixture.namespace,
        input.metadata.bodyPath,
        `staging/${operationId}.md`,
        `sha256:${'00'.repeat(32)}`,
        `sha256:${'11'.repeat(32)}`,
        now,
        now,
      );
    });
  });
  mkdirSync(join(fixture.memoryRoot, 'staging'), { recursive: true });
  writeFileSync(
    join(fixture.memoryRoot, `staging/${operationId}.md`),
    renderBodyDocument(input.metadata.memoryId, input.body),
  );
  const report = storageCheck(fixture.memoryRoot);
  assert.equal(report.valid, false);
  assert.equal(report.storageState, 'recovery-required');
  assert.ok(report.issues.some((issue) => issue.startsWith('recovery-required')));
  // Read-only: the pending operation is still there afterwards.
  const db = rawDb(fixture);
  const row = db
    .prepare('SELECT phase FROM storage_operations WHERE operation_id = ?')
    .get(operationId) as { phase: string };
  db.close();
  assert.equal(row.phase, 'body-replaced');
});

test('symlinked or hardlinked bodies are rejected by the check', () => {
  const fixture = storageFixture();
  const input = testDocument(fixture.namespace);
  write(fixture, input);
  const bodyPath = join(fixture.memoryRoot, input.metadata.bodyPath);
  const original = renderBodyDocument(input.metadata.memoryId, input.body);
  const outside = join(fixture.root, 'outside.md');
  writeFileSync(outside, original, { mode: 0o600 });
  rmSync(bodyPath);
  symlinkSync(outside, bodyPath);
  let report = storageCheck(fixture.memoryRoot);
  assert.ok(report.issues.some((issue) => issue.includes('non-linked regular file')));
  rmSync(bodyPath);
  linkSync(outside, bodyPath);
  report = storageCheck(fixture.memoryRoot);
  assert.ok(report.issues.some((issue) => issue.includes('non-linked regular file')));
});
