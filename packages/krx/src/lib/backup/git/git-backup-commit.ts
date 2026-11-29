import { cpSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Runtime } from '../../../types.js';
import { backupGit } from './git-backup-command.js';

/** Replace the device checkout content with the staged bundle and commit it. */
export function commitBundle(
  checkout: string,
  staging: string,
  sourceDigest: string,
  deadline: number,
  env: NodeJS.ProcessEnv,
  hooksPath: string,
): string {
  const allowed = new Set(['.git', 'manifest.json', 'resources']);
  for (const entry of readdirSync(checkout)) {
    if (!allowed.has(entry)) throw new Error(`Unexpected remote backup entry: ${entry}`);
  }
  rmSync(join(checkout, 'manifest.json'), { force: true });
  rmSync(join(checkout, 'resources'), { recursive: true, force: true });
  cpSync(join(staging, 'manifest.json'), join(checkout, 'manifest.json'));
  cpSync(join(staging, 'resources'), join(checkout, 'resources'), { recursive: true });
  backupGit(
    ['-C', checkout, '-c', 'core.autocrlf=false', 'add', '-f', '--', 'manifest.json', 'resources'],
    deadline,
    env,
    hooksPath,
  );
  backupGit(
    [
      '-C',
      checkout,
      '-c',
      'user.name=Kyrbis Backup',
      '-c',
      'user.email=kyrbis@localhost',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '--quiet',
      '-m',
      `backup: ${sourceDigest}`,
    ],
    deadline,
    env,
    hooksPath,
  );
  return backupGit(['-C', checkout, 'rev-parse', 'HEAD'], deadline, env, hooksPath);
}

/** Read the current remote device-ref commit, or undefined when unreachable. */
export function remoteRefCommit(
  runtime: Runtime,
  remoteUrl: string,
  ref: string,
  deadline: number,
  hooksPath: string,
): string | undefined {
  try {
    const commit = backupGit(
      ['ls-remote', '--refs', remoteUrl, ref],
      deadline,
      runtime.env,
      hooksPath,
    )
      .split(/\s+/)
      .at(0);
    return commit && /^[a-f0-9]{40,64}$/.test(commit) ? commit : undefined;
  } catch {
    return undefined;
  }
}
