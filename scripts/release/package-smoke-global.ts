import { spawnSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { isPathInside } from '@harnessmith/shared/filesystem/path';

function globalExecutable(binDirectory: string, name: string): string {
  const executable = join(binDirectory, name);
  if (!existsSync(executable)) throw new Error(`Global PATH shim is missing: ${executable}`);
  const prefix = process.platform === 'win32' ? binDirectory : dirname(binDirectory);
  const packageBin =
    process.platform === 'win32'
      ? join(prefix, 'node_modules', 'harnessmith', 'bin')
      : join(prefix, 'lib', 'node_modules', 'harnessmith', 'bin');
  const resolved = realpathSync(executable);
  const resolvesToCandidate = isPathInside(realpathSync(packageBin), resolved);
  const isWindowsShim =
    process.platform === 'win32' && isPathInside(realpathSync(binDirectory), resolved);
  if (!resolvesToCandidate && !isWindowsShim) {
    throw new Error(`Global PATH shim does not resolve to the candidate package: ${executable}`);
  }
  return executable;
}

export function exerciseGlobalLauncher(binDirectory: string, home: string): string {
  const outerExecutable = globalExecutable(
    binDirectory,
    process.platform === 'win32' ? 'harnessmith.cmd' : 'harnessmith',
  );
  const runtimeExecutable = globalExecutable(
    binDirectory,
    process.platform === 'win32' ? 'harness.cmd' : 'harness',
  );
  const env = {
    ...process.env,
    PATH: `${binDirectory}${delimiter}${process.env.PATH ?? ''}`,
    HOME: home,
    CODEX_HOME: join(home, 'codex-home'),
    HARNESS_HOME: join(home, 'hub'),
    HARNESS_MEMORY_HOME: join(home, 'agent-docs'),
    HARNESS_PERSONAL_HOME: join(home, 'personal-harness'),
    HARNESS_REPOSITORY_ROOT: home,
    HARNESS_OWNER: 'package-smoke',
    NODE_ENV: 'test',
  };
  const installHarness = spawnSync(
    outerExecutable,
    ['install', '--agent', 'codex', '--no-init-global', '--yes', '--json'],
    { cwd: home, encoding: 'utf8', env },
  );
  if (installHarness.status !== 0) {
    throw new Error(
      `Global PATH shim could not install the Harness: ${installHarness.stderr || installHarness.stdout}`,
    );
  }
  const runtime = spawnSync(runtimeExecutable, ['version', '--json'], {
    cwd: home,
    encoding: 'utf8',
    env,
  });
  if (runtime.status !== 0) {
    throw new Error(
      `Global PATH shim could not run the harness Runtime bin: ${runtime.stderr || runtime.stdout}`,
    );
  }
  const report = JSON.parse(runtime.stdout) as { harnessVersion?: string };
  if (!report.harnessVersion) throw new Error('Global Runtime version output is incomplete');
  return report.harnessVersion;
}
