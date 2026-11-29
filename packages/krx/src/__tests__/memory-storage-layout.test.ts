import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { UnsupportedSchemaError } from '@kyrbis/shared/errors/unsupported-schema';
import { test } from 'vitest';
import { openStorageDb, storageDbPath } from '../lib/memory/storage/storage-db.js';
import { StorageFailureError } from '../lib/memory/storage/storage-errors.js';
import {
  detectStorageLayout,
  initializeStorageRoot,
} from '../lib/memory/storage/storage-layout.js';
import { storageSchemaIssues } from '../lib/memory/storage/storage-schema.js';
import { assertMode } from './helpers/harness.js';
import { globalStorageFixture, storageFixture } from './helpers/memory-storage.js';

test('clean install creates the managed layout with 0700/0600 modes and user_version 2', () => {
  const { globalRoot } = globalStorageFixture();
  assert.equal(detectStorageLayout(globalRoot), 'managed');
  assert.deepEqual(readdirSync(globalRoot).sort(), [
    'content',
    'metadata.sqlite',
    'recovery',
    'staging',
  ]);
  assertMode(globalRoot, 0o700);
  assertMode(storageDbPath(globalRoot), 0o600);
  assertMode(join(globalRoot, 'content'), 0o700);
  const db = openStorageDb(globalRoot, { readOnly: true });
  try {
    assert.equal(
      (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version,
      2,
    );
    assert.equal(
      (db.prepare('PRAGMA foreign_keys').get() as { foreign_keys: number }).foreign_keys,
      1,
    );
    assert.deepEqual(storageSchemaIssues(db), []);
  } finally {
    db.close();
  }
  const again = initializeStorageRoot(globalRoot);
  assert.equal(again.action, 'unchanged');
});

test('project clean install uses the central binding without the legacy skeleton', () => {
  const fixture = storageFixture();
  assert.equal(detectStorageLayout(fixture.memoryRoot), 'managed');
  assert.equal(existsSync(join(fixture.memoryRoot, 'README.md')), false);
  assert.equal(existsSync(join(fixture.memoryRoot, 'core.md')), false);
  assert.equal(existsSync(join(fixture.projectRoot, '.agent-docs')), false);
  const again = initializeStorageRoot(fixture.memoryRoot);
  assert.equal(again.action, 'unchanged');
});

test('legacy Markdown roots fail closed with a stable unsupported-schema payload', () => {
  const { root, globalRoot } = globalStorageFixture();
  const legacyRoot = join(root, 'legacy-memory');
  mkdirSync(legacyRoot, { recursive: true });
  writeFileSync(join(legacyRoot, 'README.md'), '# legacy\n');
  writeFileSync(join(legacyRoot, 'core.md'), '# legacy core\n');
  writeFileSync(join(legacyRoot, 'profile.md'), '# legacy profile\n');
  assert.equal(detectStorageLayout(legacyRoot), 'legacy');
  assert.throws(
    () => initializeStorageRoot(legacyRoot),
    (error: unknown) => {
      assert.ok(error instanceof UnsupportedSchemaError);
      const payload = error.payload();
      assert.equal(payload.reasonCode, 'unsupported-schema');
      assert.equal(payload.expectedVersion, 2);
      assert.equal(payload.artifact, 'Memory root layout');
      assert.ok(payload.nextAction.length > 0);
      return true;
    },
  );
  // Zero writes, zero conversion, zero deletion of the old data.
  assert.deepEqual(readdirSync(legacyRoot).sort(), ['README.md', 'core.md', 'profile.md']);
  assert.equal(globalRoot.length > 0, true);
});

test('occupied and symlinked roots are rejected without takeover', () => {
  const { root } = globalStorageFixture();
  const occupied = join(root, 'occupied');
  mkdirSync(occupied, { recursive: true });
  writeFileSync(join(occupied, 'notes.txt'), 'user data');
  assert.equal(detectStorageLayout(occupied), 'occupied');
  assert.throws(
    () => initializeStorageRoot(occupied),
    (error: unknown) => error instanceof StorageFailureError && error.code === 'layout-occupied',
  );
  assert.deepEqual(readdirSync(occupied), ['notes.txt']);

  const target = join(root, 'target');
  mkdirSync(target, { recursive: true });
  const link = join(root, 'link-root');
  symlinkSync(target, link);
  assert.equal(detectStorageLayout(link), 'occupied');
});

test('DB version mismatch and schema drift fail closed; missing DB is storage-inconsistent', () => {
  const { root, globalRoot } = globalStorageFixture();
  const dbPath = storageDbPath(globalRoot);
  const raw = new DatabaseSync(dbPath);
  raw.exec('PRAGMA user_version = 1');
  raw.close();
  assert.throws(
    () => openStorageDb(globalRoot),
    (error: unknown) => {
      assert.ok(error instanceof UnsupportedSchemaError);
      assert.equal(error.foundVersion, 1);
      assert.equal(error.expectedVersion, 2);
      return true;
    },
  );

  const fresh = join(root, 'fresh');
  mkdirSync(fresh, { recursive: true });
  assert.throws(
    () => openStorageDb(fresh),
    (error: unknown) =>
      error instanceof StorageFailureError && error.code === 'storage-inconsistent',
  );

  // Schema drift: a missing column is reported, never auto-repaired.
  const { globalRoot: drifted } = globalStorageFixture();
  const driftDb = new DatabaseSync(storageDbPath(drifted));
  driftDb.exec('ALTER TABLE memory_documents DROP COLUMN summary');
  driftDb.close();
  const checkDb = openStorageDb(drifted, { readOnly: true });
  try {
    assert.ok(storageSchemaIssues(checkDb).includes('Missing column: memory_documents.summary'));
  } finally {
    checkDb.close();
  }
  assert.equal(statSync(storageDbPath(drifted)).isFile(), true);
});
