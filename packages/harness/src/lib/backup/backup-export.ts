import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { assertRuntimeCanMutate } from '../../runtime.js';
import type { Runtime } from '../../types.js';
import { atomicWrite } from '../filesystem/files.js';
import { assertSafePath, isPathInside } from '../filesystem/safe-path.js';
import { withMemoryLock } from '../memory/memory-lock.js';
import { resolveMemoryRoot } from '../memory/memory-path.js';
import { validateMemoryPreflight } from '../memory/memory-preflight.js';
import { readProjectRemoteUrls } from '../memory/project-remotes.js';
import { resolveProjectRoot } from '../project/project.js';
import {
  type BackupProfile,
  backupBundleDigest,
  backupContentClasses,
  backupSourceDigest,
  inspectProjectBackup,
  type ProjectBackupManifest,
  sha256Text,
} from './backup-contract.js';
import { selectBackupResources } from './backup-selection.js';
import { ensureProjectBinding, readProjectIdentity } from './identity.js';

export { inspectProjectBackup } from './backup-contract.js';

interface ExportProjectBackupOptions {
  runtime: Runtime;
  projectRoot: string;
  output: string;
  profile?: BackupProfile;
  includeSensitive?: boolean;
  beforePublish?: (target: string) => void;
}

export function exportProjectBackup({
  runtime,
  projectRoot,
  output,
  profile = 'durable',
  includeSensitive = false,
  beforePublish,
}: ExportProjectBackupOptions): ProjectBackupManifest {
  assertRuntimeCanMutate(runtime);
  if (profile === 'full' && !includeSensitive) {
    throw new Error('Full history export requires explicit --include-sensitive consent');
  }
  const root = resolveProjectRoot(projectRoot);
  const memoryRoot = resolveMemoryRoot(runtime, root);
  validateMemoryPreflight(memoryRoot, 'project');
  const target = resolve(output);
  if (isPathInside(memoryRoot, target)) {
    throw new Error('Backup output must be outside the memory root');
  }
  const binding = ensureProjectBinding({
    stateRoot: runtime.stateRoot,
    projectRoot: root,
    remoteUrls: readProjectRemoteUrls(root),
  });
  const identity = readProjectIdentity(runtime.stateRoot, binding.projectId);

  return withMemoryLock(
    memoryRoot,
    () => {
      validateMemoryPreflight(memoryRoot, 'project');
      const resources = selectBackupResources(root, memoryRoot, profile).map((resource) => ({
        path: resource.path,
        role: resource.role,
        encoding: 'utf8' as const,
        bytes: Buffer.byteLength(resource.content, 'utf8'),
        sha256: sha256Text(resource.content),
        content: resource.content,
      }));
      const manifest: ProjectBackupManifest = {
        format: 'harnessmith-project-backup',
        schemaVersion: 1,
        bundleId: `backup_${randomUUID()}`,
        project: {
          projectId: binding.projectId,
          displayName: identity.displayName,
          remoteAliases: identity.remoteAliases,
        },
        contentClasses: backupContentClasses.filter((role) =>
          resources.some((resource) => resource.role === role),
        ),
        sourceDigest: backupSourceDigest(resources),
        resources: resources.map(({ content: _content, ...resource }) => resource),
        bundleDigest: '',
      };
      manifest.bundleDigest = backupBundleDigest(manifest);
      writeBundle(target, manifest, resources, beforePublish);
      return manifest;
    },
    [],
    { requireExisting: true },
  );
}

function writeBundle(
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
