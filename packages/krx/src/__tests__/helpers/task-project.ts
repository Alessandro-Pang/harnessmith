import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished } from 'vitest';
import { updateAcceptance } from '../../commands/task/task-acceptance.js';
import type { Runtime, TaskVerifier } from '../../types.js';
import { capturedIo, harnessRuntime } from './harness.js';

export function taskProjectFixture(): {
  project: string;
  runtime: ReturnType<typeof harnessRuntime>;
} {
  const root = mkdtempSync(join(tmpdir(), 'harness-task-evidence-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const project = join(root, 'project');
  mkdirSync(project, { recursive: true });
  execFileSync('git', ['-C', project, 'init', '-q']);
  writeFileSync(join(project, 'verification.txt'), 'verification scope\n');
  return { project, runtime: harnessRuntime(root) };
}

/** Pre-bind a mechanical verifier on a criterion (schema 4 planning step). */
export function bindVerifier(
  runtime: Runtime,
  project: string,
  id: string,
  verifier: TaskVerifier,
  criterion = 'criterion-1',
) {
  return updateAcceptance(
    {
      project,
      id,
      criterion,
      verifier: JSON.stringify(verifier),
      // Test fixtures bind verifiers deliberately; a non-executing file/diff
      // verifier is an acknowledged act here just as it is on the CLI.
      acknowledgeVerifier: true,
    },
    capturedIo(),
    runtime,
  );
}

/** The common exit-zero test verifier used by mechanical proof fixtures. */
export function exitZeroVerifier(
  scopes: string[],
  kind: 'command' | 'test' = 'test',
): TaskVerifier {
  return { kind, command: process.execPath, args: ['-e', 'process.exit(0)'], scopes };
}

export function commitTaskProject(project: string, message: string): string {
  execFileSync('git', ['-C', project, 'add', '.']);
  execFileSync('git', [
    '-C',
    project,
    '-c',
    'user.name=Harness Test',
    '-c',
    'user.email=harness@example.test',
    'commit',
    '-q',
    '-m',
    message,
  ]);
  return execFileSync('git', ['-C', project, 'rev-parse', '--short=12', 'HEAD'], {
    encoding: 'utf8',
  }).trim();
}
