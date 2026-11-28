import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execa } from 'execa';
import { afterEach, expect, test } from 'vitest';
import { runCli } from '../cli.js';
import { resolveMemoryRoot } from '../lib/memory/core/memory-path.js';
import {
  cleanupBackupGitRoots,
  backupGitCommand as command,
  backupGitFixture as fixture,
} from './helpers/backup-git.js';
import { capturedIo, harnessRuntime } from './helpers/harness.js';

afterEach(cleanupBackupGitRoots);

test('write completion triggers best-effort backup without changing the primary command', async () => {
  const { root, runtime, projectRoot } = fixture();
  const remote = join(root, 'automatic-backup.git');
  await execa('git', ['init', '--bare', remote]);
  const enabled = command(runtime, [
    'backup',
    'remote',
    'set',
    remote,
    '--project',
    projectRoot,
    '--json',
  ]);
  command(runtime, ['backup', 'enable', '--project', projectRoot, '--json']);
  command(runtime, ['backup', 'run', '--project', projectRoot, '--json']);
  const ref = `devices/${String(enabled.deviceId)}/main`;
  const first = (await execa('git', ['--git-dir', remote, 'rev-parse', ref])).stdout;

  const automatic = capturedIo();
  expect(
    runCli(
      [
        'task',
        'checkpoint',
        '--project',
        projectRoot,
        '--id',
        'git-backup-task',
        '--summary',
        'Trigger automatic backup',
        '--next',
        'Verify the new snapshot',
      ],
      { runtime, io: automatic },
    ),
  ).toBe(0);
  expect(automatic.errors).toEqual([]);
  expect((await execa('git', ['--git-dir', remote, 'rev-parse', ref])).stdout).not.toBe(first);

  const offline = join(root, 'offline-remote.git');
  renameSync(remote, offline);
  const beforeFailure = (await execa('git', ['--git-dir', offline, 'rev-parse', ref])).stdout;
  const failed = capturedIo();
  expect(
    runCli(
      [
        'task',
        'checkpoint',
        '--project',
        projectRoot,
        '--id',
        'git-backup-task',
        '--summary',
        'Keep local write when backup is offline',
        '--next',
        'Retry later',
      ],
      { runtime, io: failed },
    ),
  ).toBe(0);
  expect(failed.errors.join('\n')).toMatch(/automatic Git backup failed/i);
  const status = command(runtime, ['backup', 'status', '--project', projectRoot, '--json']);
  expect(status.drift).toBe(true);
  expect(status.lastAttempt).toMatchObject({ outcome: 'retryable-offline', stage: 'fetch' });
  expect((await execa('git', ['--git-dir', offline, 'rev-parse', ref])).stdout).toBe(beforeFailure);
});

test('restore materializes a device bundle and transfers a fresh pending Task', async () => {
  const { root, runtime, projectRoot } = fixture();
  const remote = join(root, 'restore-backup.git');
  await execa('git', ['init', '--bare', remote]);
  const enabled = command(runtime, [
    'backup',
    'remote',
    'set',
    remote,
    '--project',
    projectRoot,
    '--json',
  ]);
  command(runtime, ['backup', 'enable', '--project', projectRoot, '--json']);
  command(runtime, ['backup', 'run', '--project', projectRoot, '--json']);

  const targetRuntime = harnessRuntime(join(root, 'restore-home'));
  const config = join(root, 'restore-gitconfig');
  writeFileSync(config, '[core]\nautocrlf = true\n');
  targetRuntime.env.GIT_CONFIG_GLOBAL = config;
  targetRuntime.env.GIT_CONFIG_NOSYSTEM = '1';
  const target = join(root, 'restore-checkout');
  mkdirSync(target, { recursive: true });
  const proposal = command(targetRuntime, [
    'backup',
    'restore',
    '--from',
    remote,
    '--device',
    String(enabled.deviceId),
    '--project',
    target,
    '--json',
  ]);
  expect(typeof proposal.proposalId).toBe('string');
  const restored = command(targetRuntime, [
    'backup',
    'restore',
    '--from',
    remote,
    '--device',
    String(enabled.deviceId),
    '--project',
    target,
    '--proposal',
    String(proposal.proposalId),
    '--yes',
    '--json',
  ]);
  const taskIds = restored.taskIds as string[];
  expect(taskIds).toHaveLength(1);
  const taskId = taskIds[0] as string;
  const targetMemoryRoot = resolveMemoryRoot(targetRuntime, target);
  const task = JSON.parse(
    readFileSync(join(targetMemoryRoot, 'working', taskId, 'task.json'), 'utf8'),
  ) as {
    status: string;
    acceptance: Array<{ status: string; evidence: unknown[] }>;
  };
  expect(task.status).toBe('in_progress');
  expect(task.acceptance.every((criterion) => criterion.status === 'pending')).toBe(true);
  expect(task.acceptance.every((criterion) => criterion.evidence.length === 0)).toBe(true);
  expect(readFileSync(join(targetMemoryRoot, 'distilled', 'example.md'), 'utf8')).toContain(
    'Version one.',
  );
});
