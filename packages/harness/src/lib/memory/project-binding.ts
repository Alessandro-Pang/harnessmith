import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, statSync } from 'node:fs';
import { basename } from 'node:path';
import { atomicWriteMany } from '../filesystem/files.js';
import { assertSafePath, canonicalPath } from '../filesystem/safe-path.js';
import { withMemoryLock } from '../memory/memory-lock.js';
import {
  type BackupStore,
  backupRegistryRoot,
  bindingPath,
  findIdentityByAliases,
  identityPath,
  type ProjectBinding,
  type ProjectIdentity,
  listProjectBindings as readBindings,
  readIdentityIfPresent,
  readProjectBinding,
  readStore,
  registryParent,
  storePath,
} from './project-registry-files.js';
import { normalizeRemoteAlias } from './remote-alias.js';

export { readProjectBinding } from './project-registry-files.js';

interface EnsureProjectBindingOptions {
  stateRoot: string;
  projectRoot: string;
  remoteUrls: string[];
  projectId?: string;
  identityHint?: {
    projectId: string;
    displayName: string;
    remoteAliases: string[];
  };
}

function normalizedAliases(remoteUrls: string[]): string[] {
  return [
    ...new Set(
      remoteUrls
        .map(normalizeRemoteAlias)
        .filter((alias): alias is string => typeof alias === 'string'),
    ),
  ].sort();
}

function writeRecords(stateRoot: string, records: Array<{ path: string; value: unknown }>): void {
  const root = backupRegistryRoot(stateRoot);
  for (const { path } of records) {
    assertSafePath(root, path);
    if (existsSync(path)) {
      const entry = lstatSync(path);
      if (!entry.isFile() || entry.isSymbolicLink() || entry.nlink !== 1) {
        throw new Error(`Unsafe project registry file: ${path}`);
      }
    }
  }
  atomicWriteMany(
    records.map(({ path, value }) => ({
      path,
      content: `${JSON.stringify(value, null, 2)}\n`,
      mode: 0o600,
    })),
  );
}

export function readProjectIdentity(stateRoot: string, projectId: string): ProjectIdentity {
  const identity = readIdentityIfPresent(stateRoot, projectId);
  if (!identity) throw new Error(`Unknown project: ${projectId}`);
  return identity;
}

export function ensureBackupStore(stateRoot: string): BackupStore {
  const root = backupRegistryRoot(stateRoot);
  return withMemoryLock(
    root,
    () => {
      const existing = readStore(stateRoot);
      if (existing) return existing;
      const store: BackupStore = {
        schemaVersion: 1,
        storeId: `store_${randomUUID()}`,
        createdAt: new Date().toISOString(),
      };
      writeRecords(stateRoot, [{ path: storePath(stateRoot), value: store }]);
      return store;
    },
    [],
    { directoryMode: 0o700 },
  );
}

export function listProjectBindings(stateRoot: string): ProjectBinding[] {
  return readBindings(stateRoot);
}

function requestedIdentity(
  stateRoot: string,
  requestedProjectId: string | undefined,
  identityHint: EnsureProjectBindingOptions['identityHint'],
  project: string,
  aliases: string[],
): ProjectIdentity {
  if (requestedProjectId) {
    const known = readIdentityIfPresent(stateRoot, requestedProjectId);
    if (known) return known;
    if (
      !identityHint ||
      identityHint.projectId !== requestedProjectId ||
      !identityHint.displayName.trim()
    ) {
      throw new Error(`Unknown project: ${requestedProjectId}`);
    }
    const now = new Date().toISOString();
    return {
      schemaVersion: 1,
      projectId: requestedProjectId,
      displayName: identityHint.displayName,
      remoteAliases: normalizedAliases(identityHint.remoteAliases),
      createdAt: now,
      updatedAt: now,
    };
  }
  const candidate = findIdentityByAliases(stateRoot, aliases);
  if (candidate) return candidate;
  const now = new Date().toISOString();
  return {
    schemaVersion: 1,
    projectId: identityHint?.projectId ?? `prj_${randomUUID()}`,
    displayName: identityHint?.displayName.trim() || basename(project),
    remoteAliases: aliases,
    createdAt: now,
    updatedAt: now,
  };
}

export function ensureProjectBinding({
  stateRoot,
  projectRoot,
  remoteUrls,
  projectId: requestedProjectId,
  identityHint,
}: EnsureProjectBindingOptions): ProjectBinding {
  const project = canonicalPath(projectRoot);
  if (!statSync(project).isDirectory())
    throw new Error(`Project root is not a directory: ${project}`);
  const aliases = normalizedAliases(remoteUrls);
  const root = backupRegistryRoot(stateRoot);
  assertSafePath(registryParent(stateRoot), root);

  return withMemoryLock(
    root,
    () => {
      const existing = readProjectBinding(stateRoot, project);
      if (existing && requestedProjectId && existing.projectId !== requestedProjectId) {
        throw new Error(`Project is already bound to ${existing.projectId}`);
      }
      if (existing && readStore(stateRoot)?.storeId !== existing.storeId) {
        throw new Error('Project binding and backup store identities do not match');
      }

      const identity = existing
        ? readProjectIdentity(stateRoot, existing.projectId)
        : requestedIdentity(stateRoot, requestedProjectId, identityHint, project, aliases);
      const remoteAliases = [...new Set([...identity.remoteAliases, ...aliases])].sort();
      for (const alias of remoteAliases) {
        const owner = findIdentityByAliases(stateRoot, [alias]);
        if (owner && owner.projectId !== identity.projectId) {
          throw new Error(`Remote alias is owned by another project: ${owner.projectId}`);
        }
      }
      const updatedIdentity =
        remoteAliases.length === identity.remoteAliases.length &&
        remoteAliases.every((alias, index) => alias === identity.remoteAliases[index])
          ? identity
          : { ...identity, remoteAliases, updatedAt: new Date().toISOString() };
      const store = readStore(stateRoot) ?? {
        schemaVersion: 1 as const,
        storeId: `store_${randomUUID()}`,
        createdAt: new Date().toISOString(),
      };
      const binding: ProjectBinding = existing ?? {
        schemaVersion: 1,
        storeId: store.storeId,
        projectId: identity.projectId,
        workspaceId: `ws_${randomUUID()}`,
        projectRoot: project,
        createdAt: new Date().toISOString(),
      };

      const records: Array<{ path: string; value: unknown }> = [];
      if (!readStore(stateRoot)) records.push({ path: storePath(stateRoot), value: store });
      if (!existing || updatedIdentity !== identity) {
        records.push({ path: identityPath(stateRoot, identity.projectId), value: updatedIdentity });
      }
      if (!existing) records.push({ path: bindingPath(stateRoot, project), value: binding });
      writeRecords(stateRoot, records);
      return binding;
    },
    [],
    { directoryMode: 0o700 },
  );
}
