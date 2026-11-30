import { UnsupportedSchemaError } from '@kyrbis/shared/errors/unsupported-schema';
import { sha256Prefixed as sha256Text } from '@kyrbis/shared/text/sha256';
import type { Runtime } from '../../../types.js';
import { withMemoryLock } from '../../filesystem/locking/memory-lock.js';
import { resolveMemoryRoot } from '../../memory/core/memory-path.js';
import { centralProjectTaskRoot } from '../../memory/project/central-store.js';
import { readProjectBinding } from '../../memory/project/project-binding.js';
import { projectNamespace } from '../../memory/storage/memory-identity.js';
import { openStorageDb } from '../../memory/storage/storage-db.js';
import { detectStorageLayout } from '../../memory/storage/storage-layout.js';
import { resolveProjectRoot } from '../../workspace/project-snapshot.js';
import { type BackupProfile, backupSourceDigest } from '../bundle/backup-contract.js';
import {
  selectStorageBackupResources,
  selectWorkStateResources,
} from '../bundle/backup-selection.js';
import { activeHandoffTransferBriefs } from '../bundle/handoff-transfer.js';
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
  const binding = readProjectBinding(runtime.stateRoot, root);
  if (!binding) throw new Error('Git backup requires a project binding');
  const memoryRoot = resolveMemoryRoot(runtime, root);
  const taskRoot = centralProjectTaskRoot(runtime, binding.projectId);
  const layout = detectStorageLayout(memoryRoot);
  if (layout === 'legacy') {
    throw new UnsupportedSchemaError('Memory root layout', 'legacy-markdown', 2);
  }
  if (layout !== 'managed') {
    throw new UnsupportedSchemaError('Memory root layout', layout, 2);
  }
  return withMemoryLock(
    memoryRoot,
    () => {
      const db = openStorageDb(memoryRoot, { readOnly: true });
      try {
        const records = selectStorageBackupResources(
          db,
          memoryRoot,
          'project',
          binding.projectId,
          profile,
          false,
        );
        const handoffBriefs = activeHandoffTransferBriefs(
          db,
          memoryRoot,
          projectNamespace(binding.projectId),
        );
        const workState = selectWorkStateResources(root, taskRoot, handoffBriefs);
        const resources = [...records, ...workState];
        return backupSourceDigest(
          resources.map((resource) => ({
            path: resource.path,
            role: resource.role,
            encoding: 'utf8' as const,
            bytes: Buffer.byteLength(resource.content, 'utf8'),
            sha256: sha256Text(resource.content),
          })),
        );
      } finally {
        db.close();
      }
    },
    [],
    { requireExisting: true },
  );
}
