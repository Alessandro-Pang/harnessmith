import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readdirSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import projectBackupManifestSchema from '../../../../../../template/skills/agent-harness/assets/schemas/project-backup-manifest.schema.json' with {
  type: 'json',
};
import { isPortablePathComponent } from '../../contract/portable-path-component.js';

import { toPosixPath } from '../../filesystem/posix-path.js';
import { assertSafePath } from '../../filesystem/safe-path.js';
import { sha256Text } from '../../filesystem/sha256.js';
import { assertMatchesSchema, compileJsonSchema } from '../../schema/assert-json-schema.js';
import { assertNoHighConfidenceSecret } from '../../security/secret-hygiene.js';
import { discoverBackupFiles, readBackupFile } from './backup-files.js';

export const backupContentClasses = [
  'durable',
  'closed-history',
  'transfer-brief',
  'sensitive-history',
] as const;
export type BackupContentClass = (typeof backupContentClasses)[number];
export type BackupProfile = 'durable' | 'full';

export interface BackupResource {
  path: string;
  role: BackupContentClass;
  encoding: 'utf8';
  bytes: number;
  sha256: string;
}

export interface ProjectBackupManifest {
  format: 'harnessmith-project-backup';
  schemaVersion: 1;
  bundleId: string;
  project: {
    projectId: string;
    displayName: string;
    remoteAliases: string[];
  };
  contentClasses: BackupContentClass[];
  sourceDigest: string;
  resources: BackupResource[];
  bundleDigest: string;
}

export interface BackupResourceContent extends BackupResource {
  content: string;
}

export interface InspectedBackup {
  root: string;
  manifest: ProjectBackupManifest;
  resources: BackupResourceContent[];
}

const manifestValidator = compileJsonSchema(projectBackupManifestSchema);
const maximumResourceBytes = 64 * 1024 * 1024;

export { sha256Text } from '../../filesystem/sha256.js';

function sha256Bytes(content: Buffer): string {
  return `sha256:${createHash('sha256').update(content).digest('hex')}`;
}

export function backupSourceDigest(resources: BackupResource[]): string {
  const identity = resources
    .map(({ path, role, sha256 }) => ({ path, role, sha256 }))
    .sort((left, right) => left.path.localeCompare(right.path));
  return sha256Text(JSON.stringify(identity));
}

export function backupBundleDigest(manifest: ProjectBackupManifest): string {
  return sha256Text(
    JSON.stringify({
      format: manifest.format,
      schemaVersion: manifest.schemaVersion,
      bundleId: manifest.bundleId,
      project: manifest.project,
      contentClasses: manifest.contentClasses,
      sourceDigest: manifest.sourceDigest,
      resources: manifest.resources,
    }),
  );
}

function portableResourcePath(path: string): void {
  if (path.includes('\\') || path.startsWith('/') || path !== path.normalize('NFC')) {
    throw new Error(`Invalid backup resource path: ${path}`);
  }
  for (const component of path.split('/')) {
    if (!isPortablePathComponent(component))
      throw new Error(`Invalid backup resource path: ${path}`);
  }
}

export function isArchivedSensitiveHistoryPath(path: string): boolean {
  return /^_archive\/\d{4}\/\d{2}\/imports\/(inputs|sessions|evidence)\//.test(path);
}

function resourceRoleMatches(path: string, role: BackupContentClass): boolean {
  if (role === 'durable') return path.startsWith('distilled/') && path.endsWith('.md');
  if (role === 'transfer-brief') return path.startsWith('transfer/') && path.endsWith('.json');
  if (role === 'closed-history') return path.startsWith('_archive/');
  return (
    isArchivedSensitiveHistoryPath(path) ||
    ['inputs/', 'sessions/', 'evidence/'].some((prefix) => path.startsWith(prefix))
  );
}

function assertBackupResourceIdentities(manifest: ProjectBackupManifest): void {
  const identities = new Set<string>();
  const paths = new Set<string>();
  for (const resource of manifest.resources) {
    portableResourcePath(resource.path);
    if (!resourceRoleMatches(resource.path, resource.role)) {
      throw new Error(`Backup resource role does not match its path: ${resource.path}`);
    }
    const identity = resource.path.toLowerCase();
    if (identities.has(identity) || paths.has(resource.path)) {
      throw new Error(`Duplicate backup resource path: ${resource.path}`);
    }
    identities.add(identity);
    paths.add(resource.path);
  }
}

function validateManifest(manifest: ProjectBackupManifest): void {
  assertMatchesSchema('Project backup manifest', manifestValidator, manifest);
  const expectedClasses = backupContentClasses.filter((role) =>
    manifest.resources.some((resource) => resource.role === role),
  );
  if (JSON.stringify(manifest.contentClasses) !== JSON.stringify(expectedClasses)) {
    throw new Error('Backup content classes do not match the selected resources');
  }
  assertBackupResourceIdentities(manifest);
  if (backupSourceDigest(manifest.resources) !== manifest.sourceDigest) {
    throw new Error('Backup source digest mismatch');
  }
  if (backupBundleDigest(manifest) !== manifest.bundleDigest) {
    throw new Error('Backup bundle digest mismatch');
  }
  assertNoHighConfidenceSecretInManifest(manifest);
}

function assertNoHighConfidenceSecretInManifest(manifest: ProjectBackupManifest): void {
  const { projectId, displayName, remoteAliases } = manifest.project;
  assertNoHighConfidenceSecret(
    [projectId, displayName, ...remoteAliases],
    'Backup project metadata',
  );
  assertNoHighConfidenceSecret(
    manifest.resources.map((resource) => resource.path),
    'Backup resource paths',
  );
}

function readManifest(root: string): ProjectBackupManifest {
  const path = resolve(root, 'manifest.json');
  validateDirectoryEntry(path);
  const manifest = JSON.parse(
    new TextDecoder('utf-8', { fatal: true }).decode(
      readBackupFile(path, 1024 * 1024, 'Backup manifest'),
    ),
  ) as ProjectBackupManifest;
  validateManifest(manifest);
  return manifest;
}

function validateDirectoryEntry(path: string): void {
  const entry = lstatSync(path);
  if (!entry.isFile() || entry.isSymbolicLink() || entry.nlink !== 1) {
    throw new Error(`Backup resource must be a non-linked regular file: ${path}`);
  }
}

export function inspectProjectBackup(root: string): InspectedBackup {
  const backupRoot = resolve(root);
  if (!existsSync(backupRoot) || !lstatSync(backupRoot).isDirectory()) {
    throw new Error(`Backup manifest is missing: ${backupRoot}`);
  }
  assertSafePath(backupRoot, backupRoot);
  for (const entry of readdirSync(backupRoot)) {
    if (!['manifest.json', 'resources'].includes(entry)) {
      throw new Error(`Unexpected backup entry: ${entry}`);
    }
  }
  const manifest = readManifest(backupRoot);
  const resourceRoot = resolve(backupRoot, 'resources');
  if (!lstatSync(resourceRoot).isDirectory() || lstatSync(resourceRoot).isSymbolicLink()) {
    throw new Error('Backup resources must be a regular directory');
  }
  assertSafePath(resourceRoot, resourceRoot);
  const discovered = discoverBackupFiles(resourceRoot);
  if (discovered.length !== manifest.resources.length) {
    throw new Error('Unexpected resources or missing backup resources');
  }
  let totalBytes = 0;
  const resources = manifest.resources.map((resource) => {
    const path = resolve(resourceRoot, ...resource.path.split('/'));
    assertSafePath(resourceRoot, path);
    validateDirectoryEntry(path);
    const bytes = readBackupFile(path, 2 * 1024 * 1024, 'Backup resource');
    if (bytes.length !== resource.bytes || sha256Bytes(bytes) !== resource.sha256) {
      throw new Error(`Backup resource digest mismatch: ${resource.path}`);
    }
    const content = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    totalBytes += bytes.length;
    if (totalBytes > maximumResourceBytes) throw new Error('Backup total resource budget exceeded');
    assertNoHighConfidenceSecret([content], `Backup resource ${resource.path}`);
    return { ...resource, content };
  });
  const discoveredPaths = discovered
    .map((path) => toPosixPath(relative(resourceRoot, path)))
    .sort();
  const manifestPaths = resources.map((resource) => resource.path).sort();
  if (JSON.stringify(discoveredPaths) !== JSON.stringify(manifestPaths)) {
    throw new Error('Unexpected resources or missing backup resources');
  }
  return { root: backupRoot, manifest, resources };
}

export function backupArchiveYearMonth(path: string): { year: string; month: string } {
  const archivePath = path.startsWith('_archive/') ? path.slice('_archive/'.length) : '';
  const [year, month] = archivePath.split('/');
  if (year && month && /^\d{4}$/.test(year) && /^\d{2}$/.test(month)) return { year, month };
  const current = new Date();
  return {
    year: String(current.getUTCFullYear()),
    month: String(current.getUTCMonth() + 1).padStart(2, '0'),
  };
}
