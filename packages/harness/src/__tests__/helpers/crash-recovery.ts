import { execFileSync } from 'node:child_process';
import { readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { userDataCoordinationTargets } from '../../lib/filesystem/user-data-lock.js';
import { packageRoot } from './harness.js';

/**
 * Runs TypeScript code in a real child process so `process.exit` models a hard
 * crash (no in-process cleanup). Returns the child exit code (0 = completed).
 */
export function crashInChild(code: string, args: string[]): number {
  try {
    execFileSync(
      process.execPath,
      ['--import', 'tsx', '--input-type=module', '-e', code, ...args],
      { cwd: packageRoot, stdio: 'pipe', timeout: 120_000 },
    );
  } catch (error) {
    const status = (error as { status?: number | null }).status;
    if (typeof status === 'number') return status;
    throw error;
  }
  return 0;
}

/**
 * A hard exit leaves proper-lockfile locks behind until their stale window.
 * Recovery tests expire that window deterministically for the fixture roots
 * only; shared coordination targets of other fixtures are never touched.
 */
export function clearFixtureLocks(fixtureRoot: string, coordinationRoots: string[]): void {
  const removeLockTrees = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (!entry.isDirectory()) continue;
      if (entry.name.endsWith('.lock')) rmSync(path, { recursive: true, force: true });
      else removeLockTrees(path);
    }
  };
  removeLockTrees(fixtureRoot);
  for (const { target } of userDataCoordinationTargets(coordinationRoots)) {
    rmSync(`${target}.lock`, { recursive: true, force: true });
    rmSync(target, { recursive: true, force: true });
  }
}

export function moveCrashCode(): string {
  const helper = join(packageRoot, 'packages/harness/src/__tests__/helpers/harness.ts');
  const move = join(packageRoot, 'packages/harness/src/lib/project/project-move.ts');
  return [
    `import { harnessRuntime } from ${JSON.stringify(helper)};`,
    `import { applyProjectMove } from ${JSON.stringify(move)};`,
    `const [root, oldRoot, newRoot, proposalId, hook] = process.argv.slice(1);`,
    `const runtime = harnessRuntime(root);`,
    `applyProjectMove(runtime, oldRoot, newRoot, proposalId, {`,
    `  [hook]: () => process.exit(9),`,
    `});`,
  ].join('\n');
}

export function migrationCrashCode(): string {
  const helper = join(packageRoot, 'packages/harness/src/__tests__/helpers/harness.ts');
  const migration = join(
    packageRoot,
    'packages/harness/src/lib/project/project-memory-migration.ts',
  );
  return [
    `import { join } from 'node:path';`,
    `import { harnessRuntime } from ${JSON.stringify(helper)};`,
    `import { applyProjectMemoryMigration } from ${JSON.stringify(migration)};`,
    `const [root, proposalId, hook] = process.argv.slice(1);`,
    `const runtime = harnessRuntime(root);`,
    `applyProjectMemoryMigration(runtime, join(root, 'checkout'), proposalId, {`,
    `  [hook]: () => process.exit(9),`,
    `});`,
  ].join('\n');
}
