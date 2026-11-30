import { resolve } from 'node:path';
import { UnsupportedSchemaError } from '@kyrbis/shared/errors/unsupported-schema';
import { isPathInside } from '@kyrbis/shared/filesystem/path';
import { assertRuntimeCanMutate } from '../../../runtime.js';
import type { Runtime } from '../../../types.js';
import { withMemoryLock } from '../../filesystem/locking/memory-lock.js';
import {
  centralProjectMemoryRoot,
  centralProjectTaskRoot,
  ensureCentralProjectRecord,
  initializeCentralStore,
} from '../../memory/project/central-store.js';
import { ensureProjectBinding, readProjectIdentity } from '../../memory/project/project-binding.js';
import { projectNamespace } from '../../memory/storage/memory-identity.js';
import { openStorageDb } from '../../memory/storage/storage-db.js';
import { detectStorageLayout, initializeStorageRoot } from '../../memory/storage/storage-layout.js';
import { ensureCentralProjectContext } from '../../project/project-memory.js';
import { readProjectRemoteUrls } from '../../workspace/project-remotes.js';
import { resolveProjectRoot } from '../../workspace/project-snapshot.js';
import type { BackupProfile, ProjectBackupManifest } from './backup-contract.js';
import { buildBackupManifest, writeBundle } from './backup-export-write.js';
import { selectStorageBackupResources, selectWorkStateResources } from './backup-selection.js';
import { activeHandoffTransferBriefs } from './handoff-transfer.js';

export { inspectProjectBackup } from './backup-contract.js';

interface ExportProjectBackupOptions {
  runtime: Runtime;
  projectRoot: string;
  output: string;
  profile?: BackupProfile;
  includeSensitive?: boolean;
  beforePublish?: (target: string) => void;
}

/**
 * Schema 2 project export (design §3.6 / WP1 Task/Backup integration). The
 * managed SQLite root exports canonical per-record metadata + body pairs, never
 * the database itself. The independent central Task store additionally exports
 * active Task transfer briefs, closed task history and active schema 2 handoff
 * briefs. Legacy Memory documents are never read. Export creates a pending
 * publication only — it never advances a published or applied sync base.
 */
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
  const binding = ensureProjectBinding({
    stateRoot: runtime.stateRoot,
    projectRoot: root,
    remoteUrls: readProjectRemoteUrls(root),
  });
  initializeCentralStore(runtime);
  ensureCentralProjectRecord(runtime, binding.projectId);
  const memoryRoot = centralProjectMemoryRoot(runtime, binding.projectId);
  const taskRoot = centralProjectTaskRoot(runtime, binding.projectId);
  const target = resolve(output);
  if (isPathInside(memoryRoot, target)) {
    throw new Error('Backup output must be outside the memory root');
  }
  const identity = readProjectIdentity(runtime.stateRoot, binding.projectId);
  const layout = detectStorageLayout(memoryRoot);
  if (layout === 'legacy') {
    throw new UnsupportedSchemaError('Memory root layout', 'legacy-markdown', 2);
  }
  if (layout !== 'managed') {
    // Export must never leave a binding without its central context.
    ensureCentralProjectContext(runtime, root);
    initializeStorageRoot(memoryRoot);
  }
  const resources = withMemoryLock(
    memoryRoot,
    () => {
      const db = openStorageDb(memoryRoot, { readOnly: true });
      try {
        const records = selectStorageBackupResources(
          db,
          memoryRoot,
          'project',
          binding.projectId,
          profile,
          false,
        );
        const handoffBriefs = activeHandoffTransferBriefs(
          db,
          memoryRoot,
          projectNamespace(binding.projectId),
        );
        const workState = selectWorkStateResources(root, taskRoot, handoffBriefs);
        return [...records, ...workState].sort((left, right) =>
          left.path.localeCompare(right.path),
        );
      } finally {
        db.close();
      }
    },
    [],
    { requireExisting: true },
  );
  const manifest = buildBackupManifest('project', resources, {
    project: {
      projectId: binding.projectId,
      displayName: identity.displayName,
      remoteAliases: identity.remoteAliases,
    },
  });
  writeBundle(target, manifest, resources, beforePublish);
  return manifest;
}

interface ExportGlobalBackupOptions {
  runtime: Runtime;
  output: string;
  profile?: BackupProfile;
  includeProfile?: boolean;
  includeSensitive?: boolean;
  beforePublish?: (target: string) => void;
}

/**
 * Independent global bundle (design §3.6.2 / T07-10). Shared findings are the
 * default content; current-profile entries require explicit --include-profile
 * and sensitive global history requires full + --include-sensitive. Project
 * backups never implicitly include any of this data.
 */
export function exportGlobalBackup({
  runtime,
  output,
  profile = 'durable',
  includeProfile = false,
  includeSensitive = false,
  beforePublish,
}: ExportGlobalBackupOptions): ProjectBackupManifest {
  assertRuntimeCanMutate(runtime);
  if (profile === 'full' && !includeSensitive) {
    throw new Error('Full history export requires explicit --include-sensitive consent');
  }
  const globalRoot = runtime.memoryHome;
  initializeStorageRoot(globalRoot);
  const target = resolve(output);
  if (isPathInside(globalRoot, target)) {
    throw new Error('Backup output must be outside the memory root');
  }
  const resources = withMemoryLock(
    globalRoot,
    () => {
      const db = openStorageDb(globalRoot, { readOnly: true });
      try {
        return selectStorageBackupResources(
          db,
          globalRoot,
          'global',
          null,
          profile,
          includeProfile,
        );
      } finally {
        db.close();
      }
    },
    [],
    { requireExisting: true },
  );
  const manifest = buildBackupManifest('global', resources, { global: { includeProfile } });
  writeBundle(target, manifest, resources, beforePublish);
  return manifest;
}
