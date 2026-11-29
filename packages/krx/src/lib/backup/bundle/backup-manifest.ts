import { lstatSync } from 'node:fs';
import { resolve } from 'node:path';
import { UnsupportedSchemaError } from '@kyrbis/shared/errors/unsupported-schema';
import projectBackupManifestSchema from '../../../../../../template/skills/krx-harness/assets/schemas/project-backup-manifest.schema.json' with {
  type: 'json',
};
import { assertMatchesSchema, compileJsonSchema } from '../../schema/assert-json-schema.js';
import { assertNoHighConfidenceSecret } from '../../security/secret-hygiene.js';
import { backupContentClasses, type ProjectBackupManifest } from './backup-contract.js';
import { readBackupFile } from './backup-files.js';
import {
  backupBundleDigest,
  backupSourceDigest,
  portableResourcePath,
  resourceRoleMatches,
} from './backup-paths.js';

const manifestValidator = compileJsonSchema(projectBackupManifestSchema);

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

function assertManifestSchemaVersion(manifest: Record<string, unknown>): void {
  if (manifest.schemaVersion !== 2) {
    throw new UnsupportedSchemaError(
      'Project backup manifest',
      manifest.schemaVersion,
      2,
      'Keep the old bundle untouched; re-export it with the current schema 2 backup writer.',
    );
  }
}

function assertManifestScope(manifest: ProjectBackupManifest): void {
  if (manifest.scope === 'project' && !manifest.project) {
    throw new Error('Project backup manifest is missing its project identity');
  }
  if (manifest.scope === 'global' && !manifest.global) {
    throw new Error('Global backup manifest is missing its global block');
  }
  if (manifest.scope === 'project' && manifest.global) {
    throw new Error('Project backup manifest must not carry a global block');
  }
  if (manifest.scope === 'global' && manifest.project) {
    throw new Error('Global backup manifest must not carry a project identity');
  }
}

function validateManifest(manifest: ProjectBackupManifest): void {
  assertManifestSchemaVersion(manifest as unknown as Record<string, unknown>);
  assertMatchesSchema('Project backup manifest', manifestValidator, manifest);
  assertManifestScope(manifest);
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
  const project = manifest.project;
  if (project) {
    assertNoHighConfidenceSecret(
      [project.projectId, project.displayName, ...project.remoteAliases],
      'Backup project metadata',
    );
  }
  assertNoHighConfidenceSecret(
    manifest.resources.map((resource) => resource.path),
    'Backup resource paths',
  );
}

export function validateDirectoryEntry(path: string): void {
  const entry = lstatSync(path);
  if (!entry.isFile() || entry.isSymbolicLink() || entry.nlink !== 1) {
    throw new Error(`Backup resource must be a non-linked regular file: ${path}`);
  }
}

export function readManifest(root: string): ProjectBackupManifest {
  const path = resolve(root, 'manifest.json');
  validateDirectoryEntry(path);
  const raw = new TextDecoder('utf-8', { fatal: true }).decode(
    readBackupFile(path, 1024 * 1024, 'Backup manifest'),
  );
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error('Backup manifest must be a JSON object');
  }
  assertManifestSchemaVersion(parsed as Record<string, unknown>);
  const manifest = parsed as ProjectBackupManifest;
  validateManifest(manifest);
  return manifest;
}
