import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execa, execaSync } from 'execa';
import { afterEach, expect, test } from 'vitest';
import { initTask } from '../commands/task/task.js';
import { runGitBackup } from '../lib/backup/git/git-backup.js';
import { readGitBackupState, writeGitBackupState } from '../lib/backup/git/git-backup-store.js';
import { readProjectBinding } from '../lib/memory/project/project-registry-files.js';
import {
  cleanupBackupGitRoots,
  backupGitCommand as command,
  backupGitFixture as fixture,
  backupGitMemoryDocument as memoryDocument,
} from './helpers/backup-git.js';
import { harnessRuntime } from './helpers/harness.js';

afterEach(cleanupBackupGitRoots);

test('Git backup uploads only after enable and reconciles source drift', async () => {
  const { root, runtime, projectRoot, document } = fixture();
  const remote = join(root, 'backup-remote.git');
  await execa('git', ['init', '--bare', remote]);

  command(runtime, ['backup', 'remote', 'set', remote, '--project', projectRoot, '--json']);
  const enabled = command(runtime, ['backup', 'enable', '--project', projectRoot, '--json']);
  expect(enabled.action).toBe('enabled');
  expect(typeof enabled.deviceId).toBe('string');
  await expect(execa('git', ['--git-dir', remote, 'show-ref'])).rejects.toMatchObject({
    exitCode: 1,
  });

  const first = command(runtime, ['backup', 'run', '--project', projectRoot, '--json']);
  const ref = `devices/${String(enabled.deviceId)}/main`;
  expect(first).toMatchObject({ action: 'uploaded', ref, drift: false });
  const firstCommit = (await execa('git', ['--git-dir', remote, 'rev-parse', ref])).stdout;

  const unchanged = command(runtime, ['backup', 'run', '--project', projectRoot, '--json']);
  expect(unchanged.action).toBe('unchanged');
  expect((await execa('git', ['--git-dir', remote, 'rev-parse', ref])).stdout).toBe(firstCommit);

  writeFileSync(document, memoryDocument('Git backup finding', 'Version two requires reconcile.'));
  const drift = command(runtime, ['backup', 'status', '--project', projectRoot, '--json']);
  expect(drift).toMatchObject({ action: 'status', enabled: true, drift: true });
  const second = command(runtime, ['backup', 'run', '--project', projectRoot, '--json']);
  expect(second).toMatchObject({ action: 'uploaded', ref, drift: false });
  expect(second.sourceDigest).not.toBe(first.sourceDigest);
  expect((await execa('git', ['--git-dir', remote, 'rev-parse', ref])).stdout).not.toBe(
    firstCommit,
  );
});

test('two devices keep independent refs and one device cannot advance the other', async () => {
  const { root, runtime, projectRoot } = fixture();
  const remote = join(root, 'shared-backup.git');
  await execa('git', ['init', '--bare', remote]);
  const otherRoot = join(root, 'other-device');
  const otherRuntime = harnessRuntime(otherRoot);
  const otherProject = join(otherRoot, 'checkout');
  mkdirSync(otherProject, { recursive: true });
  initTask(otherRuntime, {
    project: otherProject,
    id: 'other-device-task',
    objective: 'Back up the other device',
    acceptance: ['Keep an independent ref'],
    nextAction: 'Verify both refs',
  });

  const first = command(runtime, [
    'backup',
    'remote',
    'set',
    remote,
    '--project',
    projectRoot,
    '--json',
  ]);
  command(runtime, ['backup', 'enable', '--project', projectRoot, '--json']);
  command(otherRuntime, ['backup', 'remote', 'set', remote, '--project', otherProject, '--json']);
  const other = command(otherRuntime, ['backup', 'enable', '--project', otherProject, '--json']);
  command(runtime, ['backup', 'run', '--project', projectRoot, '--json']);
  command(otherRuntime, ['backup', 'run', '--project', otherProject, '--json']);

  const firstRef = `devices/${String(first.deviceId)}/main`;
  const otherRef = `devices/${String(other.deviceId)}/main`;
  const otherCommit = (await execa('git', ['--git-dir', remote, 'rev-parse', otherRef])).stdout;
  command(runtime, ['backup', 'run', '--project', projectRoot, '--json']);
  expect((await execa('git', ['--git-dir', remote, 'rev-parse', otherRef])).stdout).toBe(
    otherCommit,
  );
  expect(firstRef).not.toBe(otherRef);
});

test('non-fast-forward is a conflict and never force pushes', async () => {
  const { root, runtime, projectRoot, document } = fixture();
  const remote = join(root, 'conflict-backup.git');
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
  const external = join(root, 'external-checkout');
  await execa('git', ['clone', '--quiet', '--no-checkout', remote, external]);
  await execa('git', ['-C', external, 'checkout', '--quiet', '-B', 'main', `origin/${ref}`]);
  const manifest = join(external, 'manifest.json');
  writeFileSync(manifest, `${readFileSync(manifest, 'utf8')}\n`);
  await execa('git', ['-C', external, 'add', 'manifest.json']);
  await execa('git', [
    '-C',
    external,
    '-c',
    'user.name=External Writer',
    '-c',
    'user.email=external@localhost',
    'commit',
    '--quiet',
    '-m',
    'external advance',
  ]);
  const externalCommit = (await execa('git', ['-C', external, 'rev-parse', 'HEAD'])).stdout;
  writeFileSync(document, memoryDocument('Git backup finding', 'Local change must survive.'));

  expect(() =>
    runGitBackup(runtime, projectRoot, {
      beforePush: () => {
        execaSync('git', ['-C', external, 'push', 'origin', `HEAD:refs/heads/${ref}`]);
      },
    }),
  ).toThrow(/non-fast-forward|fetch first|rejected|failed/i);
  expect((await execa('git', ['--git-dir', remote, 'rev-parse', ref])).stdout).toBe(externalCommit);
  expect(readFileSync(document, 'utf8')).toContain('Local change must survive.');
  const status = command(runtime, ['backup', 'status', '--project', projectRoot, '--json']);
  expect(status.drift).toBe(true);
  expect(status.lastAttempt).toMatchObject({ outcome: 'conflict', stage: 'push' });
});

test('disable prevents explicit and automatic uploads without deleting remote history', async () => {
  const { root, runtime, projectRoot } = fixture();
  const remote = join(root, 'disable-backup.git');
  await execa('git', ['init', '--bare', remote]);
  command(runtime, ['backup', 'remote', 'set', remote, '--project', projectRoot, '--json']);
  command(runtime, ['backup', 'enable', '--project', projectRoot, '--json']);
  command(runtime, ['backup', 'run', '--project', projectRoot, '--json']);
  const disabled = command(runtime, ['backup', 'disable', '--project', projectRoot, '--json']);
  expect(disabled).toMatchObject({ action: 'disabled', enabled: false });
  expect(() => command(runtime, ['backup', 'run', '--project', projectRoot, '--json'])).toThrow(
    /disabled/i,
  );
  expect(command(runtime, ['backup', 'status', '--project', projectRoot, '--json']).enabled).toBe(
    false,
  );
});

test('a stale run cannot push or re-enable backup after disable', async () => {
  const { root, runtime, projectRoot, document } = fixture();
  const remote = join(root, 'disable-race.git');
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
  const before = (await execa('git', ['--git-dir', remote, 'rev-parse', ref])).stdout;
  writeFileSync(document, memoryDocument('Git backup finding', 'Concurrent local change.'));
  const binding = readProjectBinding(runtime.stateRoot, projectRoot);
  if (!binding) throw new Error('Expected project binding');

  expect(() =>
    runGitBackup(runtime, projectRoot, {
      beforePush: () => {
        const state = readGitBackupState(runtime.stateRoot, binding.projectId);
        if (!state) throw new Error('Expected backup state');
        writeGitBackupState(runtime.stateRoot, {
          ...state,
          enabled: false,
          updatedAt: new Date().toISOString(),
        });
      },
    }),
  ).toThrow(/disabled|configuration changed/i);
  expect((await execa('git', ['--git-dir', remote, 'rev-parse', ref])).stdout).toBe(before);
  const state = readGitBackupState(runtime.stateRoot, binding.projectId);
  expect(state?.enabled).toBe(false);
  expect(state?.lastAttempt?.outcome).toBe('conflict');
});
