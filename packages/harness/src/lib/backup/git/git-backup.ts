import { assertRuntimeCanMutate } from '../../../runtime.js';
import type { Runtime } from '../../../types.js';
import { ensureProjectBinding } from '../../memory/project/project-binding.js';
import { readProjectRemoteUrls } from '../../workspace/project-remotes.js';
import { resolveProjectRoot } from '../../workspace/project-snapshot.js';
import type { BackupProfile } from '../bundle/backup-contract.js';
import { withGitBackupOperation } from './git-backup-operation.js';
import { currentGitBackupSourceDigest, requiredGitBackupState } from './git-backup-project.js';
import {
  type GitBackupState,
  initialGitBackupState,
  readGitBackupState,
  writeGitBackupState,
} from './git-backup-store.js';

export { runGitBackup } from './git-backup-run.js';

export function configureGitBackup(
  runtime: Runtime,
  projectRoot: string,
  remoteUrl: string,
): GitBackupState & { action: 'configured' } {
  assertRuntimeCanMutate(runtime);
  const root = resolveProjectRoot(projectRoot);
  const binding = ensureProjectBinding({
    stateRoot: runtime.stateRoot,
    projectRoot: root,
    remoteUrls: readProjectRemoteUrls(root),
  });
  return withGitBackupOperation(runtime, root, () => {
    const existing = readGitBackupState(runtime.stateRoot, binding.projectId);
    const next = initialGitBackupState(binding.projectId, remoteUrl);
    if (existing) {
      next.deviceId = existing.deviceId;
      next.createdAt = existing.createdAt;
      if (existing.remoteUrl === next.remoteUrl) {
        next.enabled = existing.enabled;
        if (existing.lastSuccess) next.lastSuccess = existing.lastSuccess;
        if (existing.lastAttempt) next.lastAttempt = existing.lastAttempt;
      }
    }
    writeGitBackupState(runtime.stateRoot, next);
    return { action: 'configured' as const, ...next };
  });
}

export function enableGitBackup(
  runtime: Runtime,
  projectRoot: string,
  {
    profile = 'durable',
    includeSensitive = false,
  }: { profile?: BackupProfile; includeSensitive?: boolean } = {},
): GitBackupState & { action: 'enabled' } {
  assertRuntimeCanMutate(runtime);
  if (profile === 'full' && !includeSensitive) {
    throw new Error('Full history backup requires explicit --include-sensitive consent');
  }
  return withGitBackupOperation(runtime, projectRoot, () => {
    const state = requiredGitBackupState(runtime, projectRoot);
    const next = {
      ...state,
      profile,
      includeSensitive,
      enabled: true,
      updatedAt: new Date().toISOString(),
    };
    writeGitBackupState(runtime.stateRoot, next);
    return { action: 'enabled' as const, ...next };
  });
}

export function disableGitBackup(
  runtime: Runtime,
  projectRoot: string,
): GitBackupState & { action: 'disabled' } {
  assertRuntimeCanMutate(runtime);
  return withGitBackupOperation(runtime, projectRoot, () => {
    const state = requiredGitBackupState(runtime, projectRoot);
    const next = { ...state, enabled: false, updatedAt: new Date().toISOString() };
    writeGitBackupState(runtime.stateRoot, next);
    return { action: 'disabled' as const, ...next };
  });
}

export function gitBackupStatus(runtime: Runtime, projectRoot: string) {
  const state = requiredGitBackupState(runtime, projectRoot);
  const sourceDigest = currentGitBackupSourceDigest(runtime, projectRoot, state.profile);
  return {
    action: 'status' as const,
    ...state,
    sourceDigest,
    drift: state.lastSuccess?.sourceDigest !== sourceDigest,
  };
}
