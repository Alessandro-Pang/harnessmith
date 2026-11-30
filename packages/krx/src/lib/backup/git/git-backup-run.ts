import { randomUUID } from 'node:crypto';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { assertRuntimeCanMutate } from '../../../runtime.js';
import type { Runtime } from '../../../types.js';
import { exportProjectBackup, inspectProjectBackup } from '../bundle/backup-export.js';
import { backupGit } from './git-backup-command.js';
import { commitBundle, remoteRefCommit } from './git-backup-commit.js';
import { withGitBackupOperation } from './git-backup-operation.js';
import { requiredGitBackupState } from './git-backup-project.js';
import { type GitBackupAttempt, writeGitBackupState } from './git-backup-store.js';
import { fetchRemoteState, unchangedResult } from './run/git-backup-run-fetch.js';
import { publicationEntriesFromInspected } from './run/git-backup-run-remote.js';
import {
  ambiguousPushOutcome,
  assertRunAuthorized,
  failedState,
  runResult,
  successfulState,
} from './run/git-backup-run-state.js';

interface PublicationSnapshot {
  manifest: ReturnType<typeof exportProjectBackup>;
  entries: ReturnType<typeof publicationEntriesFromInspected>;
}

function snapshotAndFetch(
  runtime: Runtime,
  state: ReturnType<typeof requiredGitBackupState>,
  projectRoot: string,
  operationId: string,
  staging: string,
  checkout: string,
  validation: string,
  ref: string,
  deadline: number,
  hooksPath: string,
  setStage: (stage: GitBackupAttempt['stage']) => void,
): { unchanged: ReturnType<typeof runResult> } | { ready: PublicationSnapshot } {
  const manifest = exportProjectBackup({
    runtime,
    projectRoot,
    output: staging,
    profile: state.profile,
    includeSensitive: state.includeSensitive,
  });
  // Export only creates a pending publication; the published base never
  // advances before the remote commit and bundleDigest are confirmed.
  writeGitBackupState(runtime.stateRoot, {
    ...state,
    updatedAt: new Date().toISOString(),
    pendingPublication: {
      bundleId: manifest.bundleId,
      sourceDigest: manifest.sourceDigest,
      bundleDigest: manifest.bundleDigest,
      createdAt: new Date().toISOString(),
    },
  });
  setStage('inspect');
  const inspected = inspectProjectBackup(staging);
  const entries = publicationEntriesFromInspected(inspected);
  setStage('fetch');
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
    projectRoot,
  );
  if (unchanged) return { unchanged };
  return { ready: { manifest, entries } };
}

function pushAndConfirm(
  runtime: Runtime,
  state: ReturnType<typeof requiredGitBackupState>,
  projectRoot: string,
  operationId: string,
  checkout: string,
  ref: string,
  deadline: number,
  hooksPath: string,
  commit: string,
  snapshot: PublicationSnapshot,
  hooks: { beforePush?: () => void; afterPush?: () => void },
) {
  hooks.beforePush?.();
  assertRunAuthorized(runtime, state);
  backupGit(
    ['-C', checkout, 'push', 'origin', `HEAD:refs/heads/${ref}`],
    deadline,
    runtime.env,
    hooksPath,
  );
  // Test seam: a throw here simulates a lost push response after the remote
  // already accepted the commit.
  hooks.afterPush?.();
  const confirmed = remoteRefCommit(runtime, state.remoteUrl, ref, deadline, hooksPath);
  if (confirmed !== commit) {
    throw new Error(
      `Git backup push confirmation failed: remote ${ref} does not carry commit ${commit}`,
    );
  }
  const next = successfulState(runtime, state, operationId, {
    projectRoot,
    bundleId: snapshot.manifest.bundleId,
    sourceDigest: snapshot.manifest.sourceDigest,
    bundleDigest: snapshot.manifest.bundleDigest,
    ref,
    commit,
    entries: snapshot.entries,
  });
  return runResult('uploaded', next, ref, snapshot.manifest.sourceDigest);
}

function runGitBackupOperation(
  runtime: Runtime,
  projectRoot: string,
  hooks: { beforePush?: () => void; afterPush?: () => void },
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
  let pushedCommit: string | undefined;
  try {
    const prepared = snapshotAndFetch(
      runtime,
      state,
      projectRoot,
      operationId,
      staging,
      checkout,
      validation,
      ref,
      deadline,
      hooksPath,
      (next) => {
        stage = next;
      },
    );
    if ('unchanged' in prepared) return prepared.unchanged;
    stage = 'commit';
    const commit = commitBundle(
      checkout,
      staging,
      prepared.ready.manifest.sourceDigest,
      deadline,
      runtime.env,
      hooksPath,
    );
    pushedCommit = commit;
    stage = 'push';
    return pushAndConfirm(
      runtime,
      state,
      projectRoot,
      operationId,
      checkout,
      ref,
      deadline,
      hooksPath,
      commit,
      prepared.ready,
      hooks,
    );
  } catch (error) {
    if (stage === 'push' && pushedCommit) {
      const verified = ambiguousPushOutcome(
        runtime,
        state,
        operationId,
        ref,
        deadline,
        hooksPath,
        pushedCommit,
        error,
      );
      if (verified) return verified;
    }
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
  hooks: { beforePush?: () => void; afterPush?: () => void } = {},
) {
  return withGitBackupOperation(runtime, projectRoot, () =>
    runGitBackupOperation(runtime, projectRoot, hooks),
  );
}
