import type { Runtime } from '../../../types.js';
import {
  type GitBackupAttempt,
  type GitBackupState,
  readGitBackupState,
  writeGitBackupState,
} from './git-backup-store.js';

export function successfulState(
  runtime: Runtime,
  state: GitBackupState,
  runId: string,
  sourceDigest: string,
  bundleDigest: string,
  ref: string,
  commit: string,
): GitBackupState {
  const current = readGitBackupState(runtime.stateRoot, state.projectId) ?? state;
  const next = {
    ...current,
    updatedAt: new Date().toISOString(),
    lastSuccess: {
      sourceDigest,
      bundleDigest,
      ref,
      commit,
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
  action: 'uploaded' | 'unchanged',
  state: GitBackupState,
  ref: string,
  sourceDigest: string,
) {
  return { action, ...state, ref, sourceDigest, drift: false as const };
}
