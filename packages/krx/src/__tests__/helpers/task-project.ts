import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished } from 'vitest';
import { harnessRuntime } from './harness.js';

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
