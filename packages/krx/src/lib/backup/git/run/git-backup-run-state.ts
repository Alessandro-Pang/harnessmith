import type { Runtime } from '../../../../types.js';
import { readSyncBase, withPublishedBase, writeSyncBase } from '../../sync/sync-base.js';
import type { SyncBaseEntry } from '../../sync/sync-contract.js';
import { remoteRefCommit } from '../git-backup-commit.js';
import {
  type GitBackupAttempt,
  type GitBackupState,
  readGitBackupState,
  writeGitBackupState,
} from '../git-backup-store.js';

export interface ConfirmedPublication {
  projectRoot: string;
  bundleId: string;
  sourceDigest: string;
  bundleDigest: string;
  ref: string;
  commit: string;
  entries: Record<string, SyncBaseEntry>;
}

/**
 * Published base advances only here: after the remote device branch commit and
 * bundleDigest are confirmed (design §3.6.4). The applied base is never
 * touched by publication, and export pending never reaches this function.
 */
export function successfulState(
  runtime: Runtime,
  state: GitBackupState,
  runId: string,
  publication: ConfirmedPublication,
): GitBackupState {
  const current = readGitBackupState(runtime.stateRoot, state.projectId) ?? state;
  const base = readSyncBase(runtime.stateRoot, 'project', state.projectId);
  const branch = publication.ref;
  writeSyncBase(
    runtime.stateRoot,
    withPublishedBase(base, 'project', publication.projectRoot, state.projectId, {
      deviceId: state.deviceId,
      branch,
      remoteCommit: publication.commit,
      bundleId: publication.bundleId,
      sourceDigest: publication.sourceDigest,
      bundleDigest: publication.bundleDigest,
      publishedAt: new Date().toISOString(),
      entries: publication.entries,
    }),
  );
  const { pendingPublication: _pending, ...rest } = current;
  const next = {
    ...rest,
    updatedAt: new Date().toISOString(),
    lastSuccess: {
      sourceDigest: publication.sourceDigest,
      bundleDigest: publication.bundleDigest,
      ref: publication.ref,
      commit: publication.commit,
      completedAt: new Date().toISOString(),
    },
    lastAttempt: {
      runId,
      stage: 'complete' as const,
      outcome: 'success' as const,
      attemptedAt: new Date().toISOString(),
    },
  };
  writeGitBackupState(runtime.stateRoot, next);
  return next;
}

export function assertRunAuthorized(runtime: Runtime, state: GitBackupState): void {
  const latest = readGitBackupState(runtime.stateRoot, state.projectId);
  if (
    !latest?.enabled ||
    latest.remoteUrl !== state.remoteUrl ||
    latest.profile !== state.profile ||
    latest.includeSensitive !== state.includeSensitive
  ) {
    throw new Error('Git backup was disabled or its configuration changed during the run');
  }
}

function failureOutcome(stage: GitBackupAttempt['stage'], error: unknown) {
  if (/response lost|inconclusive/i.test(String(error))) return 'inconclusive' as const;
  if (/unexpected remote backup entry/i.test(String(error))) return 'validation-failed' as const;
  if (/disabled|configuration changed/i.test(String(error))) return 'conflict' as const;
  if (stage === 'push' && /non-fast-forward|fetch first|rejected/i.test(String(error))) {
    return 'conflict' as const;
  }
  if (stage === 'snapshot' || stage === 'inspect') return 'validation-failed' as const;
  if (stage === 'fetch' || stage === 'push') return 'retryable-offline' as const;
  return 'failed' as const;
}

export function failedState(
  runtime: Runtime,
  state: GitBackupState,
  runId: string,
  stage: GitBackupAttempt['stage'],
  error: unknown,
): void {
  const current = readGitBackupState(runtime.stateRoot, state.projectId) ?? state;
  writeGitBackupState(runtime.stateRoot, {
    ...current,
    updatedAt: new Date().toISOString(),
    lastAttempt: {
      runId,
      stage,
      outcome: failureOutcome(stage, error),
      attemptedAt: new Date().toISOString(),
    },
  });
}

export function runResult(
  action: 'uploaded' | 'unchanged' | 'inconclusive',
  state: GitBackupState,
  ref: string,
  sourceDigest: string,
) {
  return { action, ...state, ref, sourceDigest, drift: false as const };
}

/** Response loss or ambiguous push failure: fetch-verify, never guess success. */
export function ambiguousPushOutcome(
  runtime: Runtime,
  state: GitBackupState,
  operationId: string,
  ref: string,
  deadline: number,
  hooksPath: string,
  pushedCommit: string,
  error: unknown,
) {
  const remoteNow = remoteRefCommit(runtime, state.remoteUrl, ref, deadline, hooksPath);
  const remoteVerified = remoteNow === pushedCommit;
  failedState(
    runtime,
    state,
    operationId,
    'push',
    remoteVerified ? new Error('Git backup push response lost (inconclusive)') : error,
  );
  if (!remoteVerified) return undefined;
  const current = readGitBackupState(runtime.stateRoot, state.projectId) ?? state;
  return {
    ...runResult('inconclusive', current, ref, current.pendingPublication?.sourceDigest ?? ''),
    remoteVerified: true,
    pushedCommit,
  };
}
