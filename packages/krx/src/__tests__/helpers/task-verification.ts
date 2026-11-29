import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished } from 'vitest';
import { initTask } from '../../commands/task/task.js';
import type { TaskVerifier } from '../../types.js';
import { capturedIo, harnessRuntime } from './harness.js';

function git(project: string, args: string[]): string {
  return execFileSync('git', ['-C', project, ...args], { encoding: 'utf8' }).trim();
}

export function commit(project: string, message: string): string {
  git(project, ['add', '.']);
  git(project, [
    '-c',
    'user.name=Harness Test',
    '-c',
    'user.email=harness@example.test',
    'commit',
    '-q',
    '-m',
    message,
  ]);
  return git(project, ['rev-parse', '--short=12', 'HEAD']);
}

export function projectFixture(prefix = 'harness-task-verify-') {
  const root = mkdtempSync(join(tmpdir(), prefix));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const project = join(root, 'project');
  mkdirSync(project, { recursive: true });
  git(project, ['init', '-q']);
  return { project, runtime: harnessRuntime(root) };
}

export function initVerificationTask(
  project: string,
  runtime: ReturnType<typeof harnessRuntime>,
  id: string,
) {
  return initTask(
    runtime,
    { project, id, objective: 'Mechanically verify evidence', acceptance: ['Verified'] },
    capturedIo(),
  );
}

export function testVerifier(
  args: string[],
  scopes: string[],
  kind: 'command' | 'test' = 'test',
): TaskVerifier {
  return { kind, command: process.execPath, args, scopes };
}
