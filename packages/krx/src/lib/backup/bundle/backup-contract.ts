import { existsSync, lstatSync, readdirSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { assertSafePath } from '@kyrbis/shared/filesystem/path';
import { toPosixPath } from '../../filesystem/posix-path.js';
import type {
  MemoryDocumentKind,
  MemoryDocumentMetadata,
  MemoryDocumentType,
  ProfileRecord,
} from '../../memory/storage/memory-digest.js';
import type { MemoryNamespace } from '../../memory/storage/memory-identity.js';
import { assertNoHighConfidenceSecret } from '../../security/secret-hygiene.js';
import { discoverBackupFiles, readBackupFile } from './backup-files.js';
import { readManifest, validateDirectoryEntry } from './backup-manifest.js';
import { sha256Bytes } from './backup-paths.js';
import { validateBundleRecords } from './backup-record-inspect.js';

/**
 * Portable backup bundle schema 2 (design §3.6, WP7 T07-01). Every Memory is a
 * pair of canonical resources — metadata JSON + Markdown body — plus optional
 * per-key profile JSON and a single deletion-controls file. SQLite, WAL/SHM,
 * dumps, rowids, local indexes, capture events and verification records never
 * enter a bundle. Schema 1 artifacts fail closed with unsupported-schema.
 */
export const backupContentClasses = [
  'durable',
  'closed-history',
  'transfer-brief',
  'sensitive-history',
  'profile',
  'deletion-controls',
] as const;
export type BackupContentClass = (typeof backupContentClasses)[number];
export type BackupProfile = 'durable' | 'full';
export type BackupScope = 'project' | 'global';

export interface BackupResource {
  path: string;
  role: BackupContentClass;
  encoding: 'utf8';
  bytes: number;
  sha256: string;
}

export interface ProjectBackupManifest {
  format: 'kyrbis-project-backup';
  schemaVersion: 2;
  bundleId: string;
  scope: BackupScope;
  project?: {
    projectId: string;
    displayName: string;
    remoteAliases: string[];
  };
  global?: { includeProfile: boolean };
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

/** Canonical portable Memory record: schema 2 metadata without device-local revision. */
export type PortableMemoryRecord = Omit<MemoryDocumentMetadata, 'revision'>;
/** Canonical portable profile record: no narrative body, no device-local revision. */
export type PortableProfileRecord = Omit<ProfileRecord, 'revision'>;

export interface DeletionControlEntry {
  namespace: MemoryNamespace;
  memoryId: string;
  typedIdentity: { type: MemoryDocumentType; kind: MemoryDocumentKind };
  parentContentDigest?: string;
  contentDigest: string;
  deletedAt: string;
}

/** Non-body profile tombstone keyed by the stable dimension key (no value). */
export interface ProfileDeletionControlEntry {
  key: string;
  parentContentDigest?: string;
  contentDigest: string;
  deletedAt: string;
}

export interface DeletionControlsFile {
  format: 'kyrbis-deletion-controls';
  schemaVersion: 2;
  kind: 'deletion-controls';
  controls: DeletionControlEntry[];
  profileControls?: ProfileDeletionControlEntry[];
  controlDigest: string;
}

export {
  backupBundleDigest,
  backupSourceDigest,
  canonicalDeletionControls,
  canonicalProfileDeletionControls,
  deletionControlDigest,
  deletionControlsPath,
  profileResourcePath,
  recordBodyResourcePath,
  recordContentClass,
  recordMetadataPath,
} from './backup-paths.js';
export {
  parseDeletionControls,
  parsePortableMemoryRecord,
  parsePortableProfileRecord,
} from './backup-record-inspect.js';

const maximumResourceBytes = 64 * 1024 * 1024;

/**
 * Full bundle inspection: schema, record pairs, canonical encoding, recomputed
 * content/profile/control digests, identity/path safety and secret hygiene.
 * Any missing pair member or digest drift fails closed before any apply.
 */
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
  validateBundleRecords(manifest, resources);
  return { root: backupRoot, manifest, resources };
}
