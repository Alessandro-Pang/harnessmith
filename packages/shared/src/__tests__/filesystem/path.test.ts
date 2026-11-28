import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  assertSafePath,
  canonicalPath,
  entryExists,
  isPathInside,
  isSymlink,
  sameCanonicalPath,
  sameExistingPath,
} from '@harnessmith/shared/filesystem/path';
import { onTestFinished, test } from 'vitest';

test('path primitives handle missing suffixes, dangling links, aliases, and containment', () => {
  const root = mkdtempSync(join(tmpdir(), 'harnessmith-shared-path-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const target = join(root, 'nested', 'file.txt');
  mkdirSync(join(root, 'nested'));
  writeFileSync(target, 'content');
  const dangling = join(root, 'dangling');
  symlinkSync(join(root, 'missing'), dangling);
  const alias = join(root, 'alias');
  symlinkSync(root, alias, 'dir');

  assert.equal(canonicalPath(target), target);
  assert.equal(entryExists(dangling), true);
  assert.equal(isSymlink(dangling), true);
  assert.equal(isSymlink(target), false);
  assert.equal(isSymlink(join(root, 'missing')), false);
  assert.equal(isPathInside(root, target), true);
  assert.equal(isPathInside(root, join(root, '..', 'sibling')), false);
  assert.equal(sameExistingPath(root, alias), true);
  assert.equal(sameCanonicalPath(root, alias), true);
  assert.doesNotThrow(() => assertSafePath(root, target));
  assert.throws(() => assertSafePath(root, dangling), /symbolic link/);
  assert.throws(() => assertSafePath(root, join(root, '..', 'sibling')), /authorized root/);
});
