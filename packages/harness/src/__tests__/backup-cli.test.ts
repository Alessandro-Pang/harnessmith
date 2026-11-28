import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execaSync } from 'execa';
import { afterEach, expect, test } from 'vitest';
import { runCli } from '../cli.js';
import { initTask } from '../commands/task/task.js';
import { resolveMemoryRoot } from '../lib/memory/core/memory-path.js';
import { ensureProjectBinding, readProjectBinding } from '../lib/memory/project/project-binding.js';
import { initializeProjectMemory } from '../lib/project/project-memory.js';
import { capturedIo, elementAt, harnessRuntime } from './helpers/harness.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'harnessmith-backup-cli-'));
  roots.push(root);
  const runtime = harnessRuntime(root);
  const projectRoot = join(root, 'source');
  mkdirSync(projectRoot, { recursive: true });
  execaSync('git', ['init', '--quiet', projectRoot]);
  execaSync('git', [
    '-C',
    projectRoot,
    'remote',
    'add',
    'origin',
    'git@github.com:Team/Example.git',
  ]);
  initTask(runtime, {
    project: projectRoot,
    id: 'source-task',
    objective: 'Restore via the CLI',
    acceptance: ['Restore durable content'],
    nextAction: 'Verify the new task',
  });
  const memoryRoot = resolveMemoryRoot(runtime, projectRoot);
  mkdirSync(join(memoryRoot, 'distilled'), { recursive: true });
  writeFileSync(
    join(memoryRoot, 'distilled', 'example.md'),
    `---
title: CLI finding
description: CLI finding supports the restore command
type: distilled-memory
memory-kind: distilled
status: active
owners: [test-owner]
created: '2026-11-01'
updated: '2026-11-01'
project: source
tags: [cli]
scope: []
source-refs: []
source-of-truth: false
schema-version: 1
---

# CLI finding
`,
  );
  return { root, runtime, projectRoot };
}

test('backup export/inspect/restore work through the Runtime CLI', () => {
  const { root, runtime, projectRoot } = fixture();
  const output = join(root, 'bundle');
  const exportIo = capturedIo();
  expect(
    runCli(['backup', 'export', projectRoot, '--output', output, '--json'], {
      runtime,
      io: exportIo,
    }),
  ).toBe(0);
  const manifest = JSON.parse(elementAt(exportIo.logs, 0));
  expect(manifest.format).toBe('harnessmith-project-backup');

  const inspectIo = capturedIo();
  expect(runCli(['backup', 'inspect', output, '--json'], { runtime, io: inspectIo })).toBe(0);
  expect(JSON.parse(elementAt(inspectIo.logs, 0)).bundleDigest).toBe(manifest.bundleDigest);

  const targetRoot = join(root, 'target');
  mkdirSync(targetRoot, { recursive: true });
  const planIo = capturedIo();
  expect(
    runCli(['backup', 'restore', output, '--project', targetRoot, '--json'], {
      runtime,
      io: planIo,
    }),
  ).toBe(0);
  const proposal = JSON.parse(elementAt(planIo.logs, 0));
  expect(readProjectBinding(runtime.stateRoot, targetRoot)).toBeUndefined();
  expect(proposal.proposalId).toMatch(/^sha256:/);

  const applyIo = capturedIo();
  expect(
    runCli(
      [
        'backup',
        'restore',
        output,
        '--project',
        targetRoot,
        '--proposal',
        proposal.proposalId,
        '--yes',
        '--json',
      ],
      { runtime, io: applyIo },
    ),
  ).toBe(0);
  expect(JSON.parse(elementAt(applyIo.logs, 0)).taskIds).toHaveLength(1);
});

test('project list/status/bind expose only explicit local associations', () => {
  const { root, runtime, projectRoot } = fixture();
  const output = join(root, 'bundle');
  runCli(['backup', 'export', projectRoot, '--output', output, '--json'], {
    runtime,
    io: capturedIo(),
  });
  const projectId = readProjectBinding(runtime.stateRoot, projectRoot)?.projectId;
  if (!projectId) throw new Error('Expected exported project identity');
  const secondRoot = join(root, 'second-checkout');
  mkdirSync(secondRoot, { recursive: true });
  initializeProjectMemory(runtime, secondRoot);
  const secondIo = capturedIo();
  expect(
    runCli(['project', 'status', '--project', secondRoot, '--json'], {
      runtime,
      io: secondIo,
    }),
  ).toBe(0);
  expect(JSON.parse(elementAt(secondIo.logs, 0)).resolution).toBe('bound');
  const targetRoot = join(root, 'target');
  mkdirSync(targetRoot, { recursive: true });

  const bindIo = capturedIo();
  expect(
    runCli(['project', 'bind', projectId, '--project', targetRoot, '--json'], {
      runtime,
      io: bindIo,
    }),
  ).toBe(0);
  const statusIo = capturedIo();
  expect(
    runCli(['project', 'status', '--project', targetRoot, '--json'], {
      runtime,
      io: statusIo,
    }),
  ).toBe(0);
  expect(JSON.parse(elementAt(statusIo.logs, 0)).resolution).toBe('bound');
  const listIo = capturedIo();
  expect(runCli(['project', 'list', '--json'], { runtime, io: listIo })).toBe(0);
  expect(JSON.parse(elementAt(listIo.logs, 0))).toHaveLength(3);
});

test('project reconcile leaves ambiguous and no-remote projects unbound and rejects stale proposals', () => {
  const { root, runtime, projectRoot } = fixture();
  const remoteA = 'https://github.com/Team/A.git';
  const remoteB = 'https://github.com/Team/B.git';
  execaSync('git', ['-C', projectRoot, 'remote', 'set-url', 'origin', remoteA]);
  ensureProjectBinding({ stateRoot: runtime.stateRoot, projectRoot, remoteUrls: [remoteA] });
  const other = join(root, 'other');
  mkdirSync(other, { recursive: true });
  ensureProjectBinding({ stateRoot: runtime.stateRoot, projectRoot: other, remoteUrls: [remoteB] });
  const targetRoot = join(root, 'target');
  mkdirSync(targetRoot, { recursive: true });
  execaSync('git', ['init', '--quiet', targetRoot]);
  execaSync('git', ['-C', targetRoot, 'remote', 'add', 'origin', remoteA]);
  execaSync('git', ['-C', targetRoot, 'remote', 'add', 'mirror', remoteB]);
  const noRemote = join(root, 'no-remote');
  execaSync('git', ['init', '--quiet', noRemote]);

  const planIo = capturedIo();
  expect(runCli(['project', 'reconcile', '--roots', root, '--json'], { runtime, io: planIo })).toBe(
    0,
  );
  const proposal = JSON.parse(elementAt(planIo.logs, 0));
  expect(
    proposal.actions.find((action: { projectRoot: string }) => action.projectRoot === targetRoot)
      ?.action,
  ).toBe('ambiguous');
  expect(
    proposal.actions.find((action: { projectRoot: string }) => action.projectRoot === noRemote)
      ?.action,
  ).toBe('unbound');
  execaSync('git', [
    '-C',
    targetRoot,
    'remote',
    'set-url',
    'origin',
    'https://github.com/Team/Changed.git',
  ]);
  execaSync('git', ['-C', targetRoot, 'remote', 'remove', 'mirror']);
  expect(() =>
    runCli(
      [
        'project',
        'reconcile',
        '--roots',
        root,
        '--proposal',
        proposal.proposalId,
        '--yes',
        '--json',
      ],
      { runtime, io: capturedIo() },
    ),
  ).toThrow(/stale|changed/i);
  expect(readProjectBinding(runtime.stateRoot, targetRoot)).toBeUndefined();
});

test('project reconcile applies a unique remote match as one reviewed proposal', () => {
  const { root, runtime, projectRoot } = fixture();
  const output = join(root, 'bundle');
  runCli(['backup', 'export', projectRoot, '--output', output, '--json'], {
    runtime,
    io: capturedIo(),
  });
  const targetRoot = join(root, 'target');
  mkdirSync(targetRoot, { recursive: true });
  execaSync('git', ['init', '--quiet', targetRoot]);
  execaSync('git', [
    '-C',
    targetRoot,
    'remote',
    'add',
    'origin',
    'https://github.com/Team/Example.git',
  ]);

  const planIo = capturedIo();
  expect(
    runCli(['project', 'reconcile', '--roots', root, '--json'], {
      runtime,
      io: planIo,
    }),
  ).toBe(0);
  const proposal = JSON.parse(elementAt(planIo.logs, 0));
  expect(proposal.actions).toHaveLength(2);
  expect(proposal.actions.some((action: { action: string }) => action.action === 'bind')).toBe(
    true,
  );
  expect(readProjectBinding(runtime.stateRoot, targetRoot)).toBeUndefined();

  const applyIo = capturedIo();
  expect(
    runCli(
      [
        'project',
        'reconcile',
        '--roots',
        root,
        '--proposal',
        proposal.proposalId,
        '--yes',
        '--json',
      ],
      { runtime, io: applyIo },
    ),
  ).toBe(0);
  expect(readProjectBinding(runtime.stateRoot, targetRoot)?.projectId).toBe(
    readProjectBinding(runtime.stateRoot, projectRoot)?.projectId,
  );
});
