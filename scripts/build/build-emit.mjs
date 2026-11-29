import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { acquireDistLock } from './dist-lock.mjs';

const root = dirname(dirname(dirname(fileURLToPath(import.meta.url))));

/**
 * @param {string} command
 * @param {string[]} args
 * @param {import('node:child_process').SpawnSyncOptions} [options]
 */
function run(command, args, options = {}) {
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit', ...options });
  return result.status ?? 1;
}

// Hold the dist lock across clean + tsup + tsc so a vitest run can never read a
// missing or half-written root dist. clean-dist.mjs itself stays cwd-relative and
// lock-free so the isolated build-output sandbox keeps working unchanged.
const release = await acquireDistLock();
let status = 0;
try {
  status = run(process.execPath, [join(root, 'scripts', 'build', 'clean-dist.mjs')]);
  if (status === 0) status = run('tsup', ['--config', 'config/tsup.config.ts'], { shell: true });
  if (status === 0) {
    status = run('tsc', ['-p', 'config/tsconfig.public-api.json'], { shell: true });
  }
} finally {
  await release();
}
process.exit(status);
