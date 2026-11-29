import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, test } from 'vitest';
import {
  cleanupTrackedDirectories,
  snapshotDirectoryIdentity,
} from '../lib/memory/core/memory-write.js';
import { elementAt } from './helpers/harness.js';

function temporaryRoot(prefix: string): string {
  const root = mkdtempSync(join(tmpdir(), prefix));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test('directory snapshots reject a regular file', () => {
  const root = temporaryRoot('harness-memory-directory-snapshot-');
  const file = join(root, 'file.txt');
  writeFileSync(file, 'not a directory\n');

  assert.throws(() => snapshotDirectoryIdentity(file), /regular non-symlink directory/i);
});

test.skipIf(process.platform === 'win32')(
  'tracked directory cleanup reports an uninspectable recovery path',
  () => {
    const root = temporaryRoot('harness-memory-directory-inspection-');
    const file = join(root, 'file.txt');
    writeFileSync(file, 'parent is a file\n');

    const errors = cleanupTrackedDirectories(
      [{ path: join(file, 'child'), dev: 1, ino: 1, birthtimeMs: 0 }],
      'created memory',
    );

    assert.equal(errors.length, 1);
    assert.match(elementAt(errors, 0), /directory identity check failed.*recovery path/i);
  },
);
