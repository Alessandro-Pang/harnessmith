import assert from 'node:assert/strict';
import { join } from 'node:path';
import lockfile from 'proper-lockfile';
import { test } from 'vitest';

const root = join(import.meta.dirname, '..', '..', '..');
// Must stay in sync with scripts/build/dist-lock.mjs: the vitest globalSetup holds this
// lock for the whole run so a concurrent build:emit can never rebuild the root dist
// while tests read it.
const lockfilePath = join(root, 'node_modules', '.cache', 'kyrbis-dist-build.lock');

test('the test run holds the dist build lock against a concurrent build:emit', async () => {
  const locked = await lockfile.check(join(root, 'dist'), {
    realpath: false,
    lockfilePath,
    stale: 30_000,
  });
  assert.equal(
    locked,
    true,
    'vitest globalSetup must hold the dist lock for the whole run; see config/vitest-global-setup.mjs',
  );
});
