import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCli } from '../../cli.js';
import { initTask } from '../../commands/task/task.js';
import { resolveMemoryRoot } from '../../lib/memory/core/memory-path.js';
import { capturedIo, harnessRuntime } from './harness.js';

const roots: string[] = [];

export function cleanupBackupGitRoots(): void {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
}

export function backupGitMemoryDocument(title: string, finding: string): string {
  return `---
title: ${title}
description: ${title} validates Git backup behavior
type: distilled-memory
memory-kind: distilled
status: active
owners: [test-owner]
created: '2026-11-22'
updated: '2026-11-22'
project: source
tags: [backup]
scope: []
source-refs: []
source-of-truth: false
schema-version: 1
---

# ${title}

${finding}
`;
}

export function backupGitFixture() {
  const root = mkdtempSync(join(tmpdir(), 'harnessmith-backup-git-'));
  roots.push(root);
  const runtime = harnessRuntime(root);
  const projectRoot = join(root, 'source');
  mkdirSync(projectRoot, { recursive: true });
  initTask(runtime, {
    project: projectRoot,
    id: 'git-backup-task',
    objective: 'Back up project Memory',
    acceptance: ['Upload one device snapshot'],
    nextAction: 'Verify the local bare remote',
  });
  const distilled = join(resolveMemoryRoot(runtime, projectRoot), 'distilled');
  mkdirSync(distilled, { recursive: true });
  writeFileSync(
    join(distilled, 'example.md'),
    backupGitMemoryDocument('Git backup finding', 'Version one.'),
  );
  return { root, runtime, projectRoot, document: join(distilled, 'example.md') };
}

export function backupGitCommand(runtime: ReturnType<typeof harnessRuntime>, args: string[]) {
  const io = capturedIo();
  const exitCode = runCli(args, { runtime, io });
  if (exitCode !== 0) throw new Error(io.errors.join('\n') || `Command failed: ${args.join(' ')}`);
  return JSON.parse(io.logs.join('\n')) as Record<string, unknown>;
}
