import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isUnsupportedSchemaError } from '@kyrbis/shared/errors/unsupported-schema';
import { onTestFinished, test } from 'vitest';
import { centralProjectMemoryRoot } from '../lib/memory/project/central-store.js';
import { ensureProjectBinding } from '../lib/memory/project/project-binding.js';
import { openStorageDb, storageDbPath } from '../lib/memory/storage/storage-db.js';
import { withStorageTransaction } from '../lib/memory/storage/storage-transaction.js';
import { writeValidatedDocument } from '../lib/memory/storage/write-validated.js';
import {
  assertProjectionPathAvailable,
  initializeMemorySkeleton,
  removeCreatedFile,
} from '../lib/project/project-memory-skeleton.js';
import { harnessRuntime } from './helpers/harness.js';
import { storageFixture, testDocument } from './helpers/memory-storage.js';

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'krx-skeleton-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const runtime = harnessRuntime(root, { projectMemoryStore: join(root, 'central-store') });
  const projectRoot = join(root, 'checkout');
  mkdirSync(projectRoot, { recursive: true });
  return { root, runtime, projectRoot };
}

test('projection path availability fails closed on occupied and unmanaged entries', () => {
  const { runtime, projectRoot } = fixture();
  assert.doesNotThrow(() => assertProjectionPathAvailable(runtime, projectRoot));

  const occupiedFile = join(projectRoot, '.agent-docs');
  writeFileSync(occupiedFile, 'occupied\n');
  assert.throws(
    () => assertProjectionPathAvailable(runtime, projectRoot),
    /occupied by an existing directory or file/,
  );
  rmSync(occupiedFile);
  mkdirSync(occupiedFile);
  assert.throws(
    () => assertProjectionPathAvailable(runtime, projectRoot),
    /occupied by an existing directory or file/,
  );
  rmSync(occupiedFile, { recursive: true });

  const outside = join(projectRoot, 'outside');
  mkdirSync(outside);
  symlinkSync(outside, occupiedFile);
  assert.throws(
    () => assertProjectionPathAvailable(runtime, projectRoot),
    /unmanaged symbolic link/,
  );
  rmSync(occupiedFile);

  // A symlink without a binding is still unmanaged.
  const binding = ensureProjectBinding({
    stateRoot: runtime.stateRoot,
    projectRoot,
    remoteUrls: [],
  });
  const centralRoot = centralProjectMemoryRoot(runtime, binding.projectId);
  mkdirSync(centralRoot, { recursive: true });
  symlinkSync(outside, occupiedFile);
  assert.throws(
    () => assertProjectionPathAvailable(runtime, projectRoot),
    /unmanaged symbolic link/,
  );
  rmSync(occupiedFile);

  // Only the current binding's central root is an accepted link target.
  symlinkSync(centralRoot, occupiedFile);
  assert.doesNotThrow(() => assertProjectionPathAvailable(runtime, projectRoot));
});

test('removeCreatedFile deletes only the exact bytes it wrote', () => {
  const { root } = fixture();
  const path = join(root, 'created.txt');
  const errors: string[] = [];

  removeCreatedFile(path, 'anything', errors);
  assert.deepEqual(errors, []);

  writeFileSync(path, 'expected\n');
  removeCreatedFile(path, 'expected\n', errors);
  assert.equal(existsSync(path), false);
  assert.deepEqual(errors, []);

  writeFileSync(path, 'changed\n');
  removeCreatedFile(path, 'expected\n', errors);
  assert.equal(existsSync(path), true);
  assert.deepEqual(errors, [path]);

  rmSync(path);
  const linkTarget = join(root, 'link-target.txt');
  writeFileSync(linkTarget, 'expected\n');
  symlinkSync(linkTarget, path);
  const linkErrors: string[] = [];
  removeCreatedFile(path, 'expected\n', linkErrors);
  assert.deepEqual(linkErrors, [path]);
  assert.equal(existsSync(linkTarget), true);
});

test('memory skeleton clean install rolls back only a pristine layout', () => {
  const { root, runtime, projectRoot } = fixture();
  const memoryRoot = join(root, 'central-store', 'projects', 'prj_test', 'agent-docs');
  const skeleton = initializeMemorySkeleton(runtime, projectRoot, memoryRoot);
  assert.ok(skeleton.created.includes(storageDbPath(memoryRoot)));
  assert.ok(existsSync(storageDbPath(memoryRoot)));

  const errors: string[] = [];
  skeleton.rollback(errors);
  assert.deepEqual(errors, []);
  assert.equal(existsSync(memoryRoot), false);

  // Re-install after rollback is a fresh clean install again.
  const again = initializeMemorySkeleton(runtime, projectRoot, memoryRoot);
  assert.ok(again.created.includes(storageDbPath(memoryRoot)));
});

test('memory skeleton rejects legacy and occupied roots without touching them', () => {
  const { root, runtime, projectRoot } = fixture();
  const legacyRoot = join(root, 'central-store', 'legacy-root');
  mkdirSync(legacyRoot, { recursive: true });
  writeFileSync(join(legacyRoot, 'core.md'), '# legacy\n');
  assert.throws(
    () => initializeMemorySkeleton(runtime, projectRoot, legacyRoot),
    (error: unknown) => isUnsupportedSchemaError(error),
  );
  assert.ok(existsSync(join(legacyRoot, 'core.md')));

  const occupiedRoot = join(root, 'central-store', 'occupied-root');
  mkdirSync(occupiedRoot, { recursive: true });
  writeFileSync(join(occupiedRoot, 'metadata.sqlite'), 'not a database');
  writeFileSync(join(occupiedRoot, 'foreign.txt'), 'keep me\n');
  assert.throws(() => initializeMemorySkeleton(runtime, projectRoot, occupiedRoot), /occupied/);
  assert.ok(existsSync(join(occupiedRoot, 'foreign.txt')));
});

test('rollback retains a store that already holds documents', () => {
  const fixtureStorage = storageFixture();
  const { runtime, projectRoot } = fixtureStorage;
  const input = testDocument(fixtureStorage.namespace);
  withStorageTransaction(runtime, projectRoot, ({ root, db, now }) =>
    writeValidatedDocument(root, db, input, { now }),
  );
  const skeleton = initializeMemorySkeleton(runtime, projectRoot, fixtureStorage.memoryRoot);
  assert.deepEqual(skeleton.created, []);
  const errors: string[] = [];
  skeleton.rollback(errors);
  assert.ok(errors.includes(storageDbPath(fixtureStorage.memoryRoot)));
  assert.ok(existsSync(storageDbPath(fixtureStorage.memoryRoot)));
});
test('projection availability rethrows non-ENOENT lstat failures', () => {
  const { runtime, projectRoot } = fixture();
  // A file where a directory is expected makes lstat fail with ENOTDIR.
  const filePath = join(projectRoot, 'not-a-dir');
  writeFileSync(filePath, 'file');
  assert.throws(() => assertProjectionPathAvailable(runtime, filePath), /ENOTDIR/);
});

test('removeCreatedFile reports unreadable created files instead of deleting them', () => {
  const { root } = fixture();
  const path = join(root, 'created.txt');
  writeFileSync(path, 'expected\n');
  chmodSync(path, 0o000);
  const errors: string[] = [];
  try {
    removeCreatedFile(path, 'expected\n', errors);
    assert.deepEqual(errors, [path]);
    assert.ok(existsSync(path));
  } finally {
    chmodSync(path, 0o600);
  }
});

test('skeleton rollback retains foreign entries, unreadable databases and non-empty directories', () => {
  const { runtime, projectRoot } = fixture();

  // A foreign entry makes the install non-pristine: rollback keeps everything.
  const foreignRoot = join(runtime.projectMemoryStore ?? '', 'foreign-rollback');
  const foreign = initializeMemorySkeleton(runtime, projectRoot, foreignRoot);
  writeFileSync(join(foreignRoot, 'foreign.txt'), 'keep');
  const foreignErrors: string[] = [];
  foreign.rollback(foreignErrors);
  assert.deepEqual(foreignErrors, []);
  assert.ok(existsSync(join(foreignRoot, 'foreign.txt')));

  // A corrupt database cannot be proven empty: rollback reports the db path.
  const corruptRoot = join(runtime.projectMemoryStore ?? '', 'corrupt-rollback');
  const corrupt = initializeMemorySkeleton(runtime, projectRoot, corruptRoot);
  writeFileSync(storageDbPath(corruptRoot), 'not a database');
  const corruptErrors: string[] = [];
  corrupt.rollback(corruptErrors);
  assert.ok(corruptErrors.includes(storageDbPath(corruptRoot)));

  // A non-empty content directory is retained fail-closed.
  const contentRoot = join(runtime.projectMemoryStore ?? '', 'content-rollback');
  const content = initializeMemorySkeleton(runtime, projectRoot, contentRoot);
  writeFileSync(join(contentRoot, 'content', 'stray.md'), 'stray');
  const contentErrors: string[] = [];
  content.rollback(contentErrors);
  assert.ok(contentErrors.includes(join(contentRoot, 'content')));

  // A vanished pre-existing root is reported as unresolved.
  const existedRoot = join(runtime.projectMemoryStore ?? '', 'existed-rollback');
  mkdirSync(existedRoot, { recursive: true });
  const existed = initializeMemorySkeleton(runtime, projectRoot, existedRoot);
  rmSync(existedRoot, { recursive: true, force: true });
  const existedErrors: string[] = [];
  existed.rollback(existedErrors);
  assert.ok(existedErrors.includes(existedRoot));
});

test.skipIf(process.platform === 'win32')(
  'skeleton rollback reports a root it cannot remove',
  () => {
    const { runtime, projectRoot } = fixture();
    const lockedRoot = join(runtime.projectMemoryStore ?? '', 'locked-rollback');
    const skeleton = initializeMemorySkeleton(runtime, projectRoot, lockedRoot);
    // An immutable database file cannot be removed even though the root is writable.
    execFileSync('chflags', ['uchg', storageDbPath(lockedRoot)]);
    const errors: string[] = [];
    try {
      skeleton.rollback(errors);
      assert.ok(errors.includes(lockedRoot));
    } finally {
      execFileSync('chflags', ['nouchg', storageDbPath(lockedRoot)]);
    }
  },
);

test('a schema-drifted managed root fails initialization with an incomplete rollback', () => {
  const { runtime, projectRoot } = fixture();
  const driftRoot = join(runtime.projectMemoryStore ?? '', 'drift-rollback');
  mkdirSync(driftRoot, { recursive: true });
  writeFileSync(storageDbPath(driftRoot), 'not a database');
  mkdirSync(join(driftRoot, 'content'), { recursive: true });
  mkdirSync(join(driftRoot, 'staging'), { recursive: true });
  mkdirSync(join(driftRoot, 'recovery'), { recursive: true });
  assert.throws(
    () => initializeMemorySkeleton(runtime, projectRoot, driftRoot),
    /rollback was incomplete/,
  );
  assert.ok(existsSync(storageDbPath(driftRoot)));
});

test('an unexpected column rolls back cleanly and rethrows the schema error', () => {
  const { runtime, projectRoot } = fixture();
  const driftRoot = join(runtime.projectMemoryStore ?? '', 'version-rollback');
  initializeMemorySkeleton(runtime, projectRoot, driftRoot);
  const db = openStorageDb(driftRoot);
  try {
    db.exec('ALTER TABLE memory_documents ADD COLUMN unexpected TEXT');
  } finally {
    db.close();
  }
  assert.throws(
    () => initializeMemorySkeleton(runtime, projectRoot, driftRoot),
    (error: unknown) => isUnsupportedSchemaError(error),
  );
  assert.equal(existsSync(storageDbPath(driftRoot)), false);
});
