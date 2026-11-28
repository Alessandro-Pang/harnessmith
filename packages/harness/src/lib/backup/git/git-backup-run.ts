import { randomUUID } from 'node:crypto';
import { cpSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { assertRuntimeCanMutate } from '../../../runtime.js';
import type { Runtime } from '../../../types.js';
import { exportProjectBackup, inspectProjectBackup } from '../bundle/backup-export.js';
import { backupGit } from './git-backup-command.js';
import { withGitBackupOperation } from './git-backup-operation.js';
import { requiredGitBackupState } from './git-backup-project.js';
import { fetchRemoteState, unchangedResult } from './git-backup-run-fetch.js';
import {
  assertRunAuthorized,
  failedState,
  runResult,
  successfulState,
} from './git-backup-run-state.js';
import type { GitBackupAttempt } from './git-backup-store.js';

function commitBundle(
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
      'user.name=Harnessmith Backup',
      '-c',
      'user.email=harnessmith@localhost',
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

function runGitBackupOperation(
  runtime: Runtime,
  projectRoot: string,
  hooks: { beforePush?: () => void },
) {
  assertRuntimeCanMutate(runtime);
  const state = requiredGitBackupState(runtime, projectRoot);
  if (!state.enabled) throw new Error('Git backup is disabled; run backup enable first');
  const operationId = randomUUID();
  const workRoot = join(runtime.stateRoot, 'project-backup', 'work');
  const staging = join(workRoot, `${operationId}-bundle`);
  const checkout = join(workRoot, `${operationId}-checkout`);
  const validation = join(workRoot, `${operationId}-remote-inspect`);
  mkdirSync(workRoot, { recursive: true, mode: 0o700 });
  const hooksPath = join(workRoot, 'empty-hooks');
  mkdirSync(hooksPath, { recursive: true, mode: 0o700 });
  const deadline = Date.now() + 30_000;
  const ref = `devices/${state.deviceId}/main`;
  let stage: GitBackupAttempt['stage'] = 'snapshot';
  try {
    const manifest = exportProjectBackup({
      runtime,
      projectRoot,
      output: staging,
      profile: state.profile,
      includeSensitive: state.includeSensitive,
    });
    stage = 'inspect';
    inspectProjectBackup(staging);
    stage = 'fetch';
    const { remoteCommit, current } = fetchRemoteState(
      runtime,
      state,
      ref,
      checkout,
      deadline,
      hooksPath,
    );
    const unchanged = unchangedResult(
      runtime,
      state,
      operationId,
      current,
      manifest.sourceDigest,
      ref,
      remoteCommit,
      checkout,
      validation,
    );
    if (unchanged) return unchanged;
    stage = 'commit';
    const commit = commitBundle(
      checkout,
      staging,
      manifest.sourceDigest,
      deadline,
      runtime.env,
      hooksPath,
    );
    stage = 'push';
    hooks.beforePush?.();
    assertRunAuthorized(runtime, state);
    backupGit(
      ['-C', checkout, 'push', 'origin', `HEAD:refs/heads/${ref}`],
      deadline,
      runtime.env,
      hooksPath,
    );
    const next = successfulState(
      runtime,
      state,
      operationId,
      manifest.sourceDigest,
      manifest.bundleDigest,
      ref,
      commit,
    );
    return runResult('uploaded', next, ref, manifest.sourceDigest);
  } catch (error) {
    failedState(runtime, state, operationId, stage, error);
    throw error;
  } finally {
    rmSync(staging, { recursive: true, force: true });
    rmSync(checkout, { recursive: true, force: true });
    rmSync(validation, { recursive: true, force: true });
  }
}

export function runGitBackup(
  runtime: Runtime,
  projectRoot: string,
  hooks: { beforePush?: () => void } = {},
) {
  return withGitBackupOperation(runtime, projectRoot, () =>
    runGitBackupOperation(runtime, projectRoot, hooks),
  );
}
