import assert from 'node:assert/strict';
import { win32 } from 'node:path';
import { test } from 'vitest';
import { isContainedPath } from '../value-contract.js';

/**
 * The evaluator closure resolves local imports through a containment check. A hardcoded POSIX
 * `/` prefix made every Windows candidate escape the root, so the transitive runner/transport/
 * tarball closure was silently skipped and its digest never changed. These tests pin the
 * Windows path semantics of the containment predicate directly (platform-neutral relative +
 * isAbsolute + `..`), independent of the host the suite runs on.
 */
test('containment accepts Windows descendants and rejects escapes', () => {
  const root = 'C:\\repo\\kyrbis';
  // Direct and nested descendants are inside the root.
  assert.equal(
    isContainedPath(root, 'C:\\repo\\kyrbis\\packages\\evaluation\\src\\x.ts', win32),
    true,
  );
  assert.equal(isContainedPath(root, 'C:\\repo\\kyrbis', win32), true);
  // A sibling drive path or a different directory must not be contained.
  assert.equal(isContainedPath(root, 'C:\\repo\\other\\x.ts', win32), false);
  assert.equal(isContainedPath(root, 'D:\\repo\\kyrbis\\x.ts', win32), false);
  // `..` escape and absolute re-rooting are rejected.
  assert.equal(isContainedPath(root, 'C:\\repo\\kyrbis\\..\\evil\\x.ts', win32), false);
  assert.equal(isContainedPath(root, 'C:\\evil\\x.ts', win32), false);
  // A prefix that merely shares characters (kyrbis-evil) is not the root.
  assert.equal(isContainedPath(root, 'C:\\repo\\kyrbis-evil\\x.ts', win32), false);
});

test('containment keeps POSIX semantics unchanged', () => {
  const root = '/repo/kyrbis';
  assert.equal(isContainedPath(root, '/repo/kyrbis/packages/x.ts'), true);
  assert.equal(isContainedPath(root, '/repo/kyrbis'), true);
  assert.equal(isContainedPath(root, '/repo/other/x.ts'), false);
  assert.equal(isContainedPath(root, '/repo/kyrbis/../evil/x.ts'), false);
  assert.equal(isContainedPath(root, '/repo/kyrbis-evil/x.ts'), false);
});

test('containment is platform-neutral when given the matching path implementation', () => {
  // The same predicate, driven with win32, must not depend on the running platform separator.
  const root = win32.resolve('C:\\repo\\kyrbis');
  const inside = win32.join(root, 'scripts', 'release', 'package', 'npm-tarball.ts');
  const outside = win32.resolve(root, '..', 'npm-tarball.ts');
  assert.equal(isContainedPath(root, inside, win32), true);
  assert.equal(isContainedPath(root, outside, win32), false);
});
