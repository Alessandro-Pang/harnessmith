import { acquireDistLock } from '../scripts/build/dist-lock.mjs';

// Serialize the whole vitest run against build:emit so a concurrent rebuild of the
// shared root dist can never expose a missing or half-written dist to the tests that
// read it. Watch mode keeps the process alive indefinitely, so it must not hold the
// build lock; run mode (test:unit / preflight / coverage) always acquires it.
export default async function setup(vitest) {
  if (vitest?.config?.watch) return undefined;
  const release = await acquireDistLock();
  return async () => {
    await release();
  };
}
