import { cpSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { execa, execaSync } from 'execa';
import { afterEach, expect, test } from 'vitest';
import { inspectProjectBackup } from '../lib/backup/bundle/backup-contract.js';
import { exportProjectBackup } from '../lib/backup/bundle/backup-export.js';
import { runGitBackup } from '../lib/backup/git/git-backup.js';
import { readGitBackupState } from '../lib/backup/git/git-backup-store.js';
import { readSyncBase } from '../lib/backup/sync/sync-base.js';
import {
  cleanupBackupGitRoots,
  backupGitCommand as command,
  backupGitFixture as fixture,
} from './helpers/backup-git.js';
import { updateStorageRecord } from './helpers/backup-sync.js';

afterEach(cleanupBackupGitRoots);

test('Git backup uploads only after enable and advances the published base on confirmation', async () => {
  const { root, runtime, projectRoot, projectId, memoryId } = fixture();
  const remote = join(root, 'backup-remote.git');
  await execa('git', ['init', '--bare', remote]);
  command(runtime, ['backup', 'remote', 'set', remote, '--project', projectRoot, '--json']);
  const enabled = command(runtime, ['backup', 'enable', '--project', projectRoot, '--json']);
  expect(enabled.action).toBe('enabled');
  expect(readSyncBase(runtime.stateRoot, 'project', projectId)?.published ?? null).toBeNull();

  const first = command(runtime, ['backup', 'run', '--project', projectRoot, '--json']);
  const ref = `devices/${String(enabled.deviceId)}/main`;
  expect(first).toMatchObject({ action: 'uploaded', ref, drift: false });
  const firstCommit = (await execa('git', ['--git-dir', remote, 'rev-parse', ref])).stdout;
  const base = readSyncBase(runtime.stateRoot, 'project', projectId);
  expect(base?.published?.remoteCommit).toBe(firstCommit);
  expect(base?.published?.bundleDigest).toBe(
    (first as { lastSuccess?: { bundleDigest: string } }).lastSuccess?.bundleDigest,
  );
  expect(
    base?.published?.entries[`record:project:${String(enabled.projectId)}:${memoryId}`],
  ).toBeDefined();
  expect(base?.applied ?? null).toBeNull();
  expect(
    readGitBackupState(runtime.stateRoot, String(enabled.projectId))?.pendingPublication,
  ).toBeUndefined();

  const unchanged = command(runtime, ['backup', 'run', '--project', projectRoot, '--json']);
  expect(unchanged.action).toBe('unchanged');
  expect((await execa('git', ['--git-dir', remote, 'rev-parse', ref])).stdout).toBe(firstCommit);

  updateStorageRecord(
    runtime,
    projectRoot,
    memoryId,
    '# 结论\n\nVersion two requires reconcile.\n',
  );
  const drift = command(runtime, ['backup', 'status', '--project', projectRoot, '--json']);
  expect(drift).toMatchObject({ action: 'status', enabled: true, drift: true });
  const second = command(runtime, ['backup', 'run', '--project', projectRoot, '--json']);
  expect(second).toMatchObject({ action: 'uploaded', ref, drift: false });
  expect(second.sourceDigest).not.toBe(first.sourceDigest);
  expect(readSyncBase(runtime.stateRoot, 'project', projectId)?.published?.remoteCommit).not.toBe(
    firstCommit,
  );
});

test('export creates a pending publication but never advances the published base', async () => {
  const { root, runtime, projectRoot, projectId } = fixture();
  const remote = join(root, 'backup-remote.git');
  await execa('git', ['init', '--bare', remote]);
  command(runtime, ['backup', 'remote', 'set', remote, '--project', projectRoot, '--json']);
  command(runtime, ['backup', 'enable', '--project', projectRoot, '--json']);
  exportProjectBackup({ runtime, projectRoot, output: join(root, 'manual-bundle') });
  expect(readSyncBase(runtime.stateRoot, 'project', projectId)?.published ?? null).toBeNull();
});

test('a lost push response is inconclusive, fetch-verified, and does not advance the base', async () => {
  const { root, runtime, projectRoot, projectId } = fixture();
  const remote = join(root, 'backup-remote.git');
  await execa('git', ['init', '--bare', remote]);
  command(runtime, ['backup', 'remote', 'set', remote, '--project', projectRoot, '--json']);
  const enabled = command(runtime, ['backup', 'enable', '--project', projectRoot, '--json']);
  const ref = `devices/${String(enabled.deviceId)}/main`;
  const result = runGitBackup(runtime, projectRoot, {
    afterPush: () => {
      throw new Error('simulated lost push response');
    },
  });
  expect(result.action).toBe('inconclusive');
  expect((result as { remoteVerified?: boolean }).remoteVerified).toBe(true);
  // The remote actually carries the commit, but the published base stays put.
  const remoteCommit = (await execa('git', ['--git-dir', remote, 'rev-parse', ref])).stdout;
  expect((result as { pushedCommit?: string }).pushedCommit).toBe(remoteCommit);
  expect(readSyncBase(runtime.stateRoot, 'project', projectId)?.published ?? null).toBeNull();
  expect(
    readGitBackupState(runtime.stateRoot, String(enabled.projectId))?.lastAttempt?.outcome,
  ).toBe('inconclusive');
  // The next run fetch-confirms the remote and advances the published base.
  const retry = command(runtime, ['backup', 'run', '--project', projectRoot, '--json']);
  expect(retry.action).toBe('unchanged');
  expect(readSyncBase(runtime.stateRoot, 'project', projectId)?.published?.remoteCommit).toBe(
    remoteCommit,
  );
});

test('non-fast-forward push is reported as conflict and keeps the published base', async () => {
  const { root, runtime, projectRoot, projectId, memoryId } = fixture();
  const remote = join(root, 'backup-remote.git');
  await execa('git', ['init', '--bare', remote]);
  command(runtime, ['backup', 'remote', 'set', remote, '--project', projectRoot, '--json']);
  const enabled = command(runtime, ['backup', 'enable', '--project', projectRoot, '--json']);
  const ref = `devices/${String(enabled.deviceId)}/main`;
  command(runtime, ['backup', 'run', '--project', projectRoot, '--json']);
  const baseBefore = readSyncBase(runtime.stateRoot, 'project', projectId)?.published?.remoteCommit;
  updateStorageRecord(runtime, projectRoot, memoryId, '# 结论\n\nLocal drift.\n');
  const external = join(root, 'external');
  await execa('git', ['clone', '--quiet', remote, external]);
  await execa('git', ['-C', external, 'checkout', '--quiet', '-B', 'main', `origin/${ref}`]);
  await execa('git', ['-C', external, 'config', 'user.name', 'External']);
  await execa('git', ['-C', external, 'config', 'user.email', 'external@example.test']);
  await execa('git', [
    '-C',
    external,
    'commit',
    '--quiet',
    '--allow-empty',
    '-m',
    'external advance',
  ]);
  expect(() =>
    runGitBackup(runtime, projectRoot, {
      beforePush: () => {
        execaSync('git', ['-C', external, 'push', '--quiet', 'origin', `HEAD:refs/heads/${ref}`]);
      },
    }),
  ).toThrow();
  expect(
    readGitBackupState(runtime.stateRoot, String(enabled.projectId))?.lastAttempt?.outcome,
  ).toBe('conflict');
  expect(readSyncBase(runtime.stateRoot, 'project', projectId)?.published?.remoteCommit).toBe(
    baseBefore,
  );
});

test('offline push failure is retryable and never advances the base', async () => {
  const { root, runtime, projectRoot, projectId } = fixture();
  const remote = join(root, 'missing-remote.git');
  command(runtime, ['backup', 'remote', 'set', remote, '--project', projectRoot, '--json']);
  const enabled = command(runtime, ['backup', 'enable', '--project', projectRoot, '--json']);
  expect(() => command(runtime, ['backup', 'run', '--project', projectRoot, '--json'])).toThrow();
  expect(
    readGitBackupState(runtime.stateRoot, String(enabled.projectId))?.lastAttempt?.outcome,
  ).toBe('retryable-offline');
  expect(readSyncBase(runtime.stateRoot, 'project', projectId)?.published ?? null).toBeNull();
});

test('the pushed bundle contains only portable resources, never SQLite or local artifacts', async () => {
  const { root, runtime, projectRoot } = fixture();
  const remote = join(root, 'backup-remote.git');
  await execa('git', ['init', '--bare', remote]);
  command(runtime, ['backup', 'remote', 'set', remote, '--project', projectRoot, '--json']);
  const enabled = command(runtime, ['backup', 'enable', '--project', projectRoot, '--json']);
  command(runtime, ['backup', 'run', '--project', projectRoot, '--json']);
  const checkout = join(root, 'verify-checkout');
  await execa('git', ['clone', '--quiet', remote, checkout]);
  await execa('git', [
    '-C',
    checkout,
    'checkout',
    '--quiet',
    `devices/${String(enabled.deviceId)}/main`,
  ]);
  const entries = readdirSync(checkout);
  expect(entries.sort()).toEqual(['.git', 'manifest.json', 'resources']);
  const clean = join(root, 'verify-clean');
  mkdirSync(join(clean, 'resources'), { recursive: true });
  cpSync(join(checkout, 'manifest.json'), join(clean, 'manifest.json'));
  cpSync(join(checkout, 'resources'), join(clean, 'resources'), { recursive: true });
  const inspected = inspectProjectBackup(clean);
  for (const resource of inspected.resources) {
    expect(resource.path).not.toMatch(/sqlite|\.wal|\.shm|rowid|capture|verification|\.dump/i);
  }
});
