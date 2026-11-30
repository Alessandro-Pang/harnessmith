import { join } from 'node:path';
import type { Runtime } from '../../../types.js';
import { withMemoryLock } from '../../filesystem/locking/memory-lock.js';
import {
  backupRegistryRoot,
  readProjectBinding,
} from '../../memory/project/project-registry-files.js';
import { resolveProjectRoot } from '../../workspace/project-snapshot.js';

export function withGitBackupOperation<T>(
  runtime: Runtime,
  projectRoot: string,
  operation: () => T,
): T {
  const root = resolveProjectRoot(projectRoot);
  const binding = readProjectBinding(runtime.stateRoot, root);
  if (!binding) throw new Error('Git backup requires a project binding');
  return withMemoryLock(
    join(backupRegistryRoot(runtime.stateRoot), 'operations', binding.projectId),
    operation,
    [],
    { directoryMode: 0o700 },
  );
}
