import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { atomicWrite } from '@kyrbis/shared/filesystem/atomic-write';
import { assertSafePath } from '@kyrbis/shared/filesystem/path';
import { sha256Prefixed as sha256Text } from '@kyrbis/shared/text/sha256';
import {
  type BackupResource,
  backupBundleDigest,
  backupContentClasses,
  backupSourceDigest,
  inspectProjectBackup,
  type ProjectBackupManifest,
} from './backup-contract.js';

export interface ExportResource {
  path: string;
  role: BackupResource['role'];
  content: string;
}

function listedResources(resources: ExportResource[]): BackupResource[] {
  return resources.map((resource) => ({
    path: resource.path,
    role: resource.role,
    encoding: 'utf8' as const,
    bytes: Buffer.byteLength(resource.content, 'utf8'),
    sha256: sha256Text(resource.content),
  }));
}

/** Assemble a schema 2 manifest from selected resources and a scope identity. */
export function buildBackupManifest(
  scope: 'project' | 'global',
  resources: ExportResource[],
  identity:
    | { project: { projectId: string; displayName: string; remoteAliases: string[] } }
    | { global: { includeProfile: boolean } },
): ProjectBackupManifest {
  const listed = listedResources(resources);
  const manifest: ProjectBackupManifest = {
    format: 'kyrbis-project-backup',
    schemaVersion: 2,
    bundleId: `backup_${randomUUID()}`,
    scope,
    ...identity,
    contentClasses: backupContentClasses.filter((role) =>
      listed.some((resource) => resource.role === role),
    ),
    sourceDigest: backupSourceDigest(listed),
    resources: listed,
    bundleDigest: '',
  };
  manifest.bundleDigest = backupBundleDigest(manifest);
  return manifest;
}

/** Create-only bundle publication with full inspect and exact rollback. */
export function writeBundle(
  target: string,
  manifest: ProjectBackupManifest,
  resources: Array<{ path: string; content: string }>,
  beforePublish?: (target: string) => void,
): void {
  if (existsSync(target)) throw new Error(`Backup output already exists: ${target}`);
  mkdirSync(dirname(target), { recursive: true });
  assertSafePath(dirname(target), target);
  mkdirSync(target, { mode: 0o700, recursive: false });
  const identity = lstatSync(target);
  const resourceRoot = resolve(target, 'resources');
  try {
    mkdirSync(resourceRoot, { recursive: true, mode: 0o700 });
    for (const resource of resources) {
      const path = resolve(resourceRoot, ...resource.path.split('/'));
      assertSafePath(resourceRoot, path);
      atomicWrite(path, resource.content, 0o600);
    }
    atomicWrite(resolve(target, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 0o600);
    beforePublish?.(target);
    inspectProjectBackup(target);
  } catch (error) {
    const current = lstatSync(target);
    if (current.dev !== identity.dev || current.ino !== identity.ino) {
      throw new Error(`Backup export failed and rollback is incomplete: ${target}`, {
        cause: error instanceof Error ? error : undefined,
      });
    }
    rmSync(target, { recursive: true, force: true });
    throw error;
  }
}
