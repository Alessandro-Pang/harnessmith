import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execa } from 'execa';
import { afterEach, expect, test } from 'vitest';
import { initTask } from '../commands/task/task.js';
import { exportProjectBackup } from '../lib/backup/backup-export.js';
import { planProjectBackupRestore } from '../lib/backup/backup-restore.js';
import { harnessRuntime } from './helpers/harness.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function memoryDocument(title: string): string {
  return `---
title: ${title}
description: ${title} proves restore ownership under concurrency
type: distilled-memory
memory-kind: distilled
status: active
owners: [test-owner]
created: '2026-11-01'
updated: '2026-11-01'
project: source
tags: [example]
scope: []
source-refs: []
source-of-truth: false
schema-version: 1
---

# ${title}

A concurrent restore must preserve this writer's content.
`;
}

test('two restore processes cannot overwrite each other when planning the same new targets', async () => {
  const root = mkdtempSync(join(tmpdir(), 'harnessmith-backup-concurrency-'));
  roots.push(root);
  const runtime = harnessRuntime(root);
  const projectRoot = join(root, 'source');
  mkdirSync(projectRoot, { recursive: true });
  initTask(runtime, {
    project: projectRoot,
    id: 'source-task',
    objective: 'Restore concurrently',
    acceptance: ['Restore exactly one writer'],
    nextAction: 'Verify the survivor',
  });
  mkdirSync(join(projectRoot, '.agent-docs', 'distilled'), { recursive: true });
  writeFileSync(
    join(projectRoot, '.agent-docs', 'distilled', 'example.md'),
    memoryDocument('Example finding'),
  );
  const bundleA = join(root, 'bundle-a');
  exportProjectBackup({ runtime, projectRoot, output: bundleA });
  writeFileSync(
    join(projectRoot, '.agent-docs', 'distilled', 'example.md'),
    memoryDocument('Second writer finding'),
  );
  const bundleB = join(root, 'bundle-b');
  exportProjectBackup({ runtime, projectRoot, output: bundleB });
  const targetRoot = join(root, 'target');
  mkdirSync(targetRoot, { recursive: true });
  const first = planProjectBackupRestore({ runtime, bundleRoot: bundleA, projectRoot: targetRoot });
  const second = planProjectBackupRestore({
    runtime,
    bundleRoot: bundleB,
    projectRoot: targetRoot,
  });

  const repositoryRoot = join(import.meta.dirname, '..', '..', '..', '..');
  const source = `
    import { pathToFileURL } from 'node:url';
    import { join } from 'node:path';
    const [repositoryRoot, fixtureRoot, target, proposalId, bundleRoot] = process.argv.slice(1);
    const { runCli } = await import(pathToFileURL(join(repositoryRoot, 'packages/harness/src/cli.ts')).href);
    const { harnessRuntime } = await import(pathToFileURL(join(repositoryRoot, 'packages/harness/src/__tests__/helpers/harness.ts')).href);
    const runtime = harnessRuntime(join(fixtureRoot, 'worker'));
    process.exitCode = runCli(
      ['backup', 'restore', bundleRoot, '--project', target, '--proposal', proposalId, '--yes', '--json'],
      { runtime, io: console },
    );
  `;
  const attempts = await Promise.allSettled([
    execa(
      process.execPath,
      [
        '--import',
        'tsx',
        '--input-type=module',
        '--eval',
        source,
        repositoryRoot,
        root,
        targetRoot,
        first.proposalId,
        bundleA,
      ],
      {
        cwd: import.meta.dirname,
        env: { ...process.env, NODE_ENV: 'test' },
      },
    ),
    execa(
      process.execPath,
      [
        '--import',
        'tsx',
        '--input-type=module',
        '--eval',
        source,
        repositoryRoot,
        root,
        targetRoot,
        second.proposalId,
        bundleB,
      ],
      {
        cwd: import.meta.dirname,
        env: { ...process.env, NODE_ENV: 'test' },
      },
    ),
  ]);
  for (const attempt of attempts) {
    if (attempt.status === 'rejected') console.error('restore worker failed', attempt.reason);
  }
  const fulfilled = attempts.filter((attempt) => attempt.status === 'fulfilled');
  const rejected = attempts.filter((attempt) => attempt.status === 'rejected');
  expect(fulfilled).toHaveLength(1);
  expect(rejected).toHaveLength(1);

  const restored = readFileSync(join(targetRoot, '.agent-docs', 'distilled', 'example.md'), 'utf8');
  expect(restored).toMatch(/# (Example finding|Second writer finding)/);
  expect(restored).not.toMatch(/# Example finding[\s\S]*# Second writer finding/);
  expect(restored).not.toMatch(/# Second writer finding[\s\S]*# Example finding/);
  const tasks = readdirSync(join(targetRoot, '.agent-docs', 'working'), { recursive: true })
    .map(String)
    .filter((path) => path.endsWith('task.json'));
  expect(tasks).toHaveLength(1);
});
