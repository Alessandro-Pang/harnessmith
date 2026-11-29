import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import lockfile from 'proper-lockfile';

const root = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const cacheDirectory = join(root, 'node_modules', '.cache');
const lockfilePath = join(cacheDirectory, 'kyrbis-dist-build.lock');

// `build:emit` removes and rebuilds the shared root `dist` while many tests read it
// (tarball fixtures, package-artifact staging, CLI bins). A cross-process lock
// serializes the writer (build:emit) and the readers (vitest runs) so a concurrent
// build can never expose a missing or half-written `dist`. The lock lives under the
// already-ignored node_modules cache and is auto-refreshed while held, so a crashed
// holder is reclaimed after `stale` instead of wedging later runs.
const lockOptions = {
  realpath: false,
  lockfilePath,
  stale: 30_000,
  retries: { retries: 300, factor: 1, minTimeout: 1_000, maxTimeout: 1_000 },
};

export async function acquireDistLock() {
  mkdirSync(cacheDirectory, { recursive: true });
  return lockfile.lock(join(root, 'dist'), lockOptions);
}
