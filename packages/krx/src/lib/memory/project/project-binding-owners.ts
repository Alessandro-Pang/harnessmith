import { lstatSync, rmSync } from 'node:fs';
import { assertSafePath, canonicalPath } from '@kyrbis/shared/filesystem/path';
import { sameJsonValue } from '../../contract/json-identity.js';
import { withMemoryLock } from '../../filesystem/locking/memory-lock.js';
import {
  backupRegistryRoot,
  bindingPath,
  type ProjectBinding,
  readProjectBinding,
  readStore,
  writeRegistryRecords,
} from './project-registry-files.js';

/**
 * Safe owner for publishing a binding outside `ensureProjectBinding` (checkout
 * move). Runs under the registry lock, re-verifies the store identity, and
 * never overwrites a different existing binding.
 */
export function publishProjectBinding(stateRoot: string, binding: ProjectBinding): ProjectBinding {
  const project = canonicalPath(binding.projectRoot);
  if (project !== binding.projectRoot) {
    throw new Error('Project binding must use a canonical project root');
  }
  const root = backupRegistryRoot(stateRoot);
  return withMemoryLock(
    root,
    () => {
      if (readStore(stateRoot)?.storeId !== binding.storeId) {
        throw new Error('Project binding and backup store identities do not match');
      }
      const current = readProjectBinding(stateRoot, project);
      if (current && !sameJsonValue(current, binding)) {
        throw new Error(`Project is already bound to ${current.projectId}`);
      }
      writeRegistryRecords(stateRoot, [{ path: bindingPath(stateRoot, project), value: binding }]);
      return binding;
    },
    [],
    { directoryMode: 0o700 },
  );
}

/**
 * Safe owner for deleting a binding. The current record must still match the
 * expected identity exactly; arbitrary paths are never removed.
 */
export function removeProjectBinding(
  stateRoot: string,
  projectRoot: string,
  expected: ProjectBinding,
): void {
  const project = canonicalPath(projectRoot);
  const root = backupRegistryRoot(stateRoot);
  withMemoryLock(
    root,
    () => {
      const current = readProjectBinding(stateRoot, project);
      if (!current) throw new Error('Project binding is missing');
      if (!sameJsonValue(current, expected)) {
        throw new Error('Project binding does not match the expected identity');
      }
      const path = bindingPath(stateRoot, project);
      assertSafePath(root, path);
      const entry = lstatSync(path);
      if (!entry.isFile() || entry.isSymbolicLink() || entry.nlink !== 1) {
        throw new Error(`Unsafe project registry file: ${path}`);
      }
      rmSync(path, { force: true });
    },
    [],
    { directoryMode: 0o700 },
  );
}
