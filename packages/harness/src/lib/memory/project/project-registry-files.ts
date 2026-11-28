import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readdirSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { assertSafePath, canonicalPath } from '@harnessmith/shared/filesystem/path';
import { readBoundedRegularFile } from '../../filesystem/bounded-file.js';
import { atomicWriteMany } from '../../filesystem/files.js';
import { normalizeRemoteAlias } from './remote-alias.js';

export interface ProjectIdentity {
  schemaVersion: 1;
  projectId: string;
  displayName: string;
  remoteAliases: string[];
  createdAt: string;
  updatedAt: string;
}

/**
 * The single current binding structure. Schema version 2 deliberately rejects
 * every older record (including any `memoryLayout` field); there is no legacy
 * fallback and no migration path.
 */
export interface ProjectBinding {
  schemaVersion: 2;
  storeId: string;
  projectId: string;
  workspaceId: string;
  projectRoot: string;
  createdAt: string;
}

export interface BackupStore {
  schemaVersion: 1;
  storeId: string;
  createdAt: string;
}

export function backupRegistryRoot(stateRoot: string): string {
  return join(stateRoot, 'project-backup');
}

function normalizedProjectRoot(projectRoot: string): string {
  const root = canonicalPath(projectRoot).normalize('NFC');
  return process.platform === 'win32' || process.platform === 'darwin'
    ? root.toLocaleLowerCase('en-US')
    : root;
}

function validId(value: unknown, prefix: 'prj' | 'ws' | 'store'): value is string {
  return (
    typeof value === 'string' &&
    new RegExp(`^${prefix}_[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$`).test(
      value,
    )
  );
}

function readJson<T>(path: string, validate: (value: unknown) => T): T | undefined {
  if (!existsSync(path)) return undefined;
  const content = readBoundedRegularFile(path, {
    maxBytes: 64 * 1024,
    subject: 'Project backup registry',
  }).content;
  return validate(JSON.parse(content));
}

function validateStore(value: unknown): BackupStore {
  if (typeof value !== 'object' || value === null) throw new Error('Invalid backup store identity');
  const record = value as Record<string, unknown>;
  if (
    record.schemaVersion !== 1 ||
    !validId(record.storeId, 'store') ||
    typeof record.createdAt !== 'string'
  ) {
    throw new Error('Invalid backup store identity');
  }
  return record as unknown as BackupStore;
}

function validateIdentity(value: unknown): ProjectIdentity {
  if (typeof value !== 'object' || value === null)
    throw new Error('Invalid backup project identity');
  const record = value as Record<string, unknown>;
  if (
    record.schemaVersion !== 1 ||
    !validId(record.projectId, 'prj') ||
    typeof record.displayName !== 'string' ||
    !record.displayName ||
    !Array.isArray(record.remoteAliases) ||
    record.remoteAliases.some(
      (alias) => typeof alias !== 'string' || normalizeRemoteAlias(alias) !== alias,
    ) ||
    typeof record.createdAt !== 'string' ||
    typeof record.updatedAt !== 'string'
  ) {
    throw new Error('Invalid backup project identity');
  }
  return record as unknown as ProjectIdentity;
}

function validateBinding(value: unknown, stateRoot: string, projectRoot: string): ProjectBinding {
  if (typeof value !== 'object' || value === null) throw new Error('Invalid project binding');
  const record = value as Record<string, unknown>;
  if (
    record.schemaVersion !== 2 ||
    !validId(record.storeId, 'store') ||
    !validId(record.projectId, 'prj') ||
    !validId(record.workspaceId, 'ws') ||
    record.projectRoot !== projectRoot ||
    'memoryLayout' in record ||
    typeof record.createdAt !== 'string' ||
    bindingPath(stateRoot, projectRoot) !== bindingPath(stateRoot, record.projectRoot as string)
  ) {
    throw new Error('Invalid project binding');
  }
  return record as unknown as ProjectBinding;
}

export function bindingPath(stateRoot: string, projectRoot: string): string {
  const digest = createHash('sha256').update(normalizedProjectRoot(projectRoot)).digest('hex');
  return join(backupRegistryRoot(stateRoot), 'bindings', `${digest}.json`);
}

export function identityPath(stateRoot: string, projectId: string): string {
  return join(backupRegistryRoot(stateRoot), 'identities', `${projectId}.json`);
}

export function storePath(stateRoot: string): string {
  return join(backupRegistryRoot(stateRoot), 'store.json');
}

export function readStore(stateRoot: string): BackupStore | undefined {
  return readJson(storePath(stateRoot), validateStore);
}

export function readIdentityIfPresent(
  stateRoot: string,
  projectId: string,
): ProjectIdentity | undefined {
  if (!validId(projectId, 'prj')) return undefined;
  return readJson(identityPath(stateRoot, projectId), validateIdentity);
}

export function readProjectBinding(
  stateRoot: string,
  projectRoot: string,
): ProjectBinding | undefined {
  const canonical = canonicalPath(projectRoot);
  return readJson(bindingPath(stateRoot, canonical), (value) =>
    validateBinding(value, stateRoot, canonical),
  );
}

export function listProjectBindings(stateRoot: string): ProjectBinding[] {
  const directory = join(backupRegistryRoot(stateRoot), 'bindings');
  if (!existsSync(directory)) return [];
  if (!lstatSync(directory).isDirectory() || lstatSync(directory).isSymbolicLink()) {
    throw new Error('Invalid project binding directory');
  }
  const bindings = readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.name.endsWith('.json'))
    .map((entry) => {
      const path = join(directory, entry.name);
      if (!entry.isFile() || entry.isSymbolicLink())
        throw new Error('Invalid project binding entry');
      const value = readJson(path, (candidate) => candidate as ProjectBinding);
      if (!value) throw new Error('Missing project binding');
      return value;
    })
    .map((binding) => {
      const validated = readProjectBinding(stateRoot, binding.projectRoot);
      if (!validated) throw new Error('Project binding points to a missing checkout');
      return validated;
    })
    .sort((left, right) => left.projectRoot.localeCompare(right.projectRoot));
  return bindings;
}

export function findIdentityByAliases(
  stateRoot: string,
  remoteAliases: string[],
): ProjectIdentity | undefined {
  const aliases = new Set(remoteAliases);
  if (aliases.size === 0) return undefined;
  const directory = join(backupRegistryRoot(stateRoot), 'identities');
  if (!existsSync(directory)) return undefined;
  if (!lstatSync(directory).isDirectory() || lstatSync(directory).isSymbolicLink()) {
    throw new Error('Invalid project identity directory');
  }
  const matches = readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.name.endsWith('.json'))
    .map((entry) => readIdentityIfPresent(stateRoot, basename(entry.name, '.json')))
    .filter((identity): identity is ProjectIdentity => Boolean(identity))
    .filter((identity) => identity.remoteAliases.some((alias) => aliases.has(alias)));
  if (matches.length > 1) {
    throw new Error('Remote aliases match multiple projects; choose a project explicitly');
  }
  return matches[0];
}

export function registryParent(stateRoot: string): string {
  return dirname(backupRegistryRoot(stateRoot));
}

/** Safe atomic writer for registry records: regular non-linked files only. */
export function writeRegistryRecords(
  stateRoot: string,
  records: Array<{ path: string; value: unknown }>,
): void {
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
