import assert from 'node:assert/strict';
import { chmodSync, linkSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import { globalStorageFixture } from '../../../../__tests__/helpers/memory-storage.js';
import { storageCheck } from '../check/storage-check.js';
import { openStorageDb, storageDbPath } from '../storage-db.js';
import { StorageFailureError } from '../storage-errors.js';

function expectStorageFailure(run: () => unknown): void {
  assert.throws(
    run,
    (error: unknown) =>
      error instanceof StorageFailureError && error.code === 'storage-inconsistent',
  );
}

test('hardlinked database file fails closed on open and check', () => {
  const fixture = globalStorageFixture();
  const dbPath = storageDbPath(fixture.globalRoot);
  linkSync(dbPath, join(fixture.root, 'hardlink.sqlite'));
  expectStorageFailure(() => openStorageDb(fixture.globalRoot));
  const report = storageCheck(fixture.globalRoot);
  assert.equal(report.valid, false);
  assert.ok(report.issues.some((issue) => /metadata\.sqlite/.test(issue)));
});

// POSIX mode enforcement is platform-specific: the implementation skips the
// 0600 check on win32, so the drifted-mode rejection is a POSIX-only contract.
// The win32 branch is covered by the Windows contract tests below, never by
// skipping the POSIX assertion on POSIX hosts.
test.skipIf(process.platform === 'win32')(
  'database file with drifted mode fails closed on open and check',
  () => {
    const fixture = globalStorageFixture();
    chmodSync(storageDbPath(fixture.globalRoot), 0o644);
    expectStorageFailure(() => openStorageDb(fixture.globalRoot));
    const report = storageCheck(fixture.globalRoot);
    assert.equal(report.valid, false);
    assert.ok(report.issues.some((issue) => /0600|mode/.test(issue)));
  },
);

test('hardlinked WAL sidecar fails closed on open', () => {
  const fixture = globalStorageFixture();
  const walPath = `${storageDbPath(fixture.globalRoot)}-wal`;
  writeFileSync(walPath, 'wal', { mode: 0o600 });
  linkSync(walPath, join(fixture.root, 'hardlink.wal'));
  expectStorageFailure(() => openStorageDb(fixture.globalRoot));
  const report = storageCheck(fixture.globalRoot);
  assert.equal(report.valid, false);
  assert.ok(report.issues.some((issue) => /-wal/.test(issue)));
});

test.skipIf(process.platform === 'win32')(
  'SHM sidecar with drifted mode fails closed on open',
  () => {
    const fixture = globalStorageFixture();
    const shmPath = `${storageDbPath(fixture.globalRoot)}-shm`;
    writeFileSync(shmPath, 'shm', { mode: 0o644 });
    expectStorageFailure(() => openStorageDb(fixture.globalRoot));
    const report = storageCheck(fixture.globalRoot);
    assert.equal(report.valid, false);
    assert.ok(report.issues.some((issue) => /-shm/.test(issue)));
  },
);

test('symlinked database file fails closed on open', () => {
  const fixture = globalStorageFixture();
  const dbPath = storageDbPath(fixture.globalRoot);
  const outside = join(fixture.root, 'real.sqlite');
  writeFileSync(outside, 'foreign');
  const original = `${dbPath}.original`;
  // Replace the DB with a symlink to an outside file.
  renameSync(dbPath, original);
  symlinkSync(outside, dbPath);
  assert.throws(() => openStorageDb(fixture.globalRoot));
});

test('clean managed store still opens and checks successfully', () => {
  const fixture = globalStorageFixture();
  const db = openStorageDb(fixture.globalRoot);
  db.close();
  assert.equal(storageCheck(fixture.globalRoot).valid, true);
});

// Real-Windows contract: a non-linked regular database file is valid even
// though POSIX mode bits cannot be enforced there.
test.runIf(process.platform === 'win32')(
  'windows accepts a non-linked regular database file regardless of POSIX mode',
  () => {
    const fixture = globalStorageFixture();
    chmodSync(storageDbPath(fixture.globalRoot), 0o644);
    const db = openStorageDb(fixture.globalRoot);
    db.close();
    assert.equal(storageCheck(fixture.globalRoot).valid, true);
  },
);

// Mechanically exercises the win32 branch on every host: mode enforcement is
// skipped, but the non-linked regular contract still fails closed. The skip
// above must never mask link failures on any platform.
test('win32 contract skips POSIX mode but keeps the non-linked regular gate', () => {
  const descriptor = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: 'win32' });
  try {
    const fixture = globalStorageFixture();
    const dbPath = storageDbPath(fixture.globalRoot);
    chmodSync(dbPath, 0o644);
    const db = openStorageDb(fixture.globalRoot);
    db.close();
    assert.equal(storageCheck(fixture.globalRoot).valid, true);
    linkSync(dbPath, join(fixture.root, 'hardlink-win32.sqlite'));
    expectStorageFailure(() => openStorageDb(fixture.globalRoot));
    const report = storageCheck(fixture.globalRoot);
    assert.equal(report.valid, false);
  } finally {
    Object.defineProperty(process, 'platform', { value: descriptor?.value });
  }
});
