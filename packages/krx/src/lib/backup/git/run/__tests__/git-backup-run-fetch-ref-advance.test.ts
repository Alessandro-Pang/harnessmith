import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { execa, execaSync } from 'execa';
import { afterEach, expect, test } from 'vitest';
import {
  cleanupBackupGitRoots,
  backupGitCommand as command,
  backupGitFixture as fixture,
} from '../../../../../__tests__/helpers/backup-git.js';
import { runGitBackup } from '../../git-backup.js';
import { requiredGitBackupState } from '../../git-backup-project.js';
import { fetchRemoteState } from '../git-backup-run-fetch.js';

afterEach(cleanupBackupGitRoots);

/**
 * WP7 review item 13: the remote ref may advance between ls-remote and the
 * clone/checkout. fetchRemoteState must re-resolve the actual checkout HEAD
 * and confirm it against the remote, never publishing the stale ls-remote
 * commit alongside a newer checked-out bundle.
 */
test('fetch confirms the actual HEAD when the remote ref advances mid-fetch', async () => {
  const { root, runtime, projectRoot } = fixture();
  const remote = join(root, 'backup-remote.git');
  await execa('git', ['init', '--bare', remote]);
  command(runtime, ['backup', 'remote', 'set', remote, '--project', projectRoot, '--json']);
  const enabled = command(runtime, ['backup', 'enable', '--project', projectRoot, '--json']);
  const ref = `devices/${String(enabled.deviceId)}/main`;
  const first = runGitBackup(runtime, projectRoot);
  expect(first.action).toBe('uploaded');
  const firstCommit = (await execa('git', ['--git-dir', remote, 'rev-parse', ref])).stdout;

  // An external checkout stands ready to advance the device ref right after
  // ls-remote resolved it, before the clone fetches.
  const external = join(root, 'external');
  await execa('git', ['clone', '--quiet', remote, external]);
  await execa('git', ['-C', external, 'checkout', '--quiet', '-B', 'main', `origin/${ref}`]);
  await execa('git', ['-C', external, 'config', 'user.name', 'External']);
  await execa('git', ['-C', external, 'config', 'user.email', 'external@example.test']);

  const state = requiredGitBackupState(runtime, projectRoot);
  const checkout = join(root, 'race-checkout');
  const hooksPath = join(root, 'empty-hooks');
  mkdirSync(hooksPath, { recursive: true });
  const result = fetchRemoteState(runtime, state, ref, checkout, Date.now() + 30_000, hooksPath, {
    beforeClone: () => {
      execaSync('git', [
        '-C',
        external,
        'commit',
        '--quiet',
        '--allow-empty',
        '-m',
        'mid-fetch advance',
      ]);
      execaSync('git', ['-C', external, 'push', '--quiet', 'origin', `HEAD:refs/heads/${ref}`]);
    },
  });
  const advancedCommit = (await execa('git', ['--git-dir', remote, 'rev-parse', ref])).stdout;
  expect(advancedCommit).not.toBe(firstCommit);
  // The confirmed commit must be the actual checked-out HEAD, not the stale
  // ls-remote value.
  expect(result.remoteCommit).toBe(advancedCommit);
  const checkoutHead = (await execa('git', ['-C', checkout, 'rev-parse', 'HEAD'])).stdout;
  expect(result.remoteCommit).toBe(checkoutHead);
  // The empty advance keeps the bundle identity; the manifest still describes
  // the same source.
  expect(result.current?.sourceDigest).toBe(first.sourceDigest);
});
