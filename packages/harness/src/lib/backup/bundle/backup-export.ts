import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { atomicWrite } from '@harnessmith/shared/filesystem/atomic-write';
import { assertSafePath, isPathInside } from '@harnessmith/shared/filesystem/path';
import { sha256Prefixed as sha256Text } from '@harnessmith/shared/text/sha256';
import { assertRuntimeCanMutate } from '../../../runtime.js';
import type { Runtime } from '../../../types.js';
import { withMemoryLock } from '../../filesystem/memory-lock.js';
import { validateMemoryPreflight } from '../../memory/core/memory-preflight.js';
import { readProjectIdentity } from '../../memory/project/project-binding.js';
import { ensureCentralProjectContext } from '../../project/project-memory.js';
import { resolveProjectRoot } from '../../workspace/project-snapshot.js';
import {
  type BackupProfile,
  backupBundleDigest,
  backupContentClasses,
  backupSourceDigest,
  inspectProjectBackup,
  type ProjectBackupManifest,
} from './backup-contract.js';
import { selectBackupResources } from './backup-selection.js';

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
  // Export must never leave a binding without its central context: the full
  // central initialization (store, record, Memory skeleton) runs first.
  const ensured = ensureCentralProjectContext(runtime, root);
  const memoryRoot = ensured.memoryRoot;
  const target = resolve(output);
  if (isPathInside(memoryRoot, target)) {
    throw new Error('Backup output must be outside the memory root');
  }
  const binding = ensured.binding;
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
