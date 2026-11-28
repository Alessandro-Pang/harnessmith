import { sha256Prefixed as sha256Text } from '@harnessmith/shared/text/sha256';
import type { Runtime } from '../../../types.js';
import { withMemoryLock } from '../../filesystem/memory-lock.js';
import { resolveMemoryRoot } from '../../memory/core/memory-path.js';
import { readProjectBinding } from '../../memory/project/project-binding.js';
import { resolveProjectRoot } from '../../workspace/project-snapshot.js';
import { type BackupProfile, backupSourceDigest } from '../bundle/backup-contract.js';
import { selectBackupResources } from '../bundle/backup-selection.js';
import { type GitBackupState, readGitBackupState } from './git-backup-store.js';

export function requiredGitBackupState(runtime: Runtime, projectRoot: string): GitBackupState {
  const root = resolveProjectRoot(projectRoot);
  const binding = readProjectBinding(runtime.stateRoot, root);
  if (!binding) throw new Error('Git backup requires a project binding');
  const state = readGitBackupState(runtime.stateRoot, binding.projectId);
  if (!state) throw new Error('Git backup remote is not configured');
  return state;
}

export function currentGitBackupSourceDigest(
  runtime: Runtime,
  projectRoot: string,
  profile: BackupProfile = 'durable',
): string {
  const root = resolveProjectRoot(projectRoot);
  const memoryRoot = resolveMemoryRoot(runtime, root);
  return withMemoryLock(
    memoryRoot,
    () => {
      const resources = selectBackupResources(root, memoryRoot, profile).map((resource) => ({
        path: resource.path,
        role: resource.role,
        encoding: 'utf8' as const,
        bytes: Buffer.byteLength(resource.content, 'utf8'),
        sha256: sha256Text(resource.content),
      }));
      return backupSourceDigest(resources);
    },
    [],
    { requireExisting: true },
  );
}
