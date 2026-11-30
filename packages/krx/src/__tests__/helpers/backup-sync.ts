import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { sha256Prefixed as sha256Text } from '@kyrbis/shared/text/sha256';
import { onTestFinished } from 'vitest';
import {
  type BackupContentClass,
  backupBundleDigest,
  backupContentClasses,
  backupSourceDigest,
  type ProjectBackupManifest,
} from '../../lib/backup/bundle/backup-contract.js';
import { exportProjectBackup } from '../../lib/backup/bundle/backup-export.js';
import {
  centralProjectMemoryRoot,
  ensureCentralProjectRecord,
  initializeCentralStore,
} from '../../lib/memory/project/central-store.js';
import { ensureProjectBinding } from '../../lib/memory/project/project-binding.js';
import { readProjectBinding } from '../../lib/memory/project/project-registry-files.js';
import { canonicalJsonFile } from '../../lib/memory/storage/canonical-json.js';
import {
  documentContentDigest,
  type MemoryDocumentMetadata,
  renderBodyDocument,
} from '../../lib/memory/storage/memory-digest.js';
import {
  documentBodyPath,
  type MemoryNamespace,
  namespaceId,
  projectNamespace,
} from '../../lib/memory/storage/memory-identity.js';
import { initializeStorageRoot } from '../../lib/memory/storage/storage-layout.js';
import {
  initializeProjectStorage,
  withStorageTransaction,
} from '../../lib/memory/storage/storage-transaction.js';
import {
  type DocumentWriteInput,
  writeValidatedDocument,
} from '../../lib/memory/storage/write/write-validated.js';
import type { Runtime } from '../../types.js';
import { harnessRuntime } from './harness.js';
import { testDocument } from './memory-storage.js';

export interface SyncFixture {
  root: string;
  runtime: Runtime;
  sourceRoot: string;
  targetRoot: string;
  /** Device B has its own state root and central store, like a real second device. */
  targetRuntime: Runtime;
}

export function syncFixture(prefix = 'kyrbis-backup-sync-'): SyncFixture {
  const root = mkdtempSync(join(tmpdir(), prefix));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const runtime = harnessRuntime(root, { projectMemoryStore: join(root, 'central-store') });
  const sourceRoot = join(root, 'source-project');
  const targetRoot = join(root, 'target-project');
  mkdirSync(sourceRoot, { recursive: true });
  mkdirSync(targetRoot, { recursive: true });
  const targetRuntime = harnessRuntime(join(root, 'device-b'), {
    projectMemoryStore: join(root, 'device-b-store'),
  });
  return { root, runtime, sourceRoot, targetRoot, targetRuntime };
}

export interface SeededRecord {
  memoryId: string;
  contentDigest: string;
  revision: number;
  namespace: MemoryNamespace;
  bodyPath: string;
}

/** Seed one schema 2 distilled finding into a project's managed storage. */
export function seedStorageFinding(
  runtime: Runtime,
  projectRoot: string,
  overrides: Partial<DocumentWriteInput['metadata']> = {},
  body = '# 结论\n\nOnly typed durable memory may cross device boundaries.\n',
): SeededRecord {
  const initialized = initializeProjectStorage(runtime, projectRoot);
  const namespace = projectNamespace(initialized.projectId);
  const input = testDocument(
    namespace,
    { kind: 'distilled', retention: 'durable', ...overrides },
    body,
  );
  const outcome = withStorageTransaction(runtime, projectRoot, ({ root, db, now }) =>
    writeValidatedDocument(root, db, input, { now }),
  );
  if (outcome.status !== 'committed') {
    throw new Error(`Seed write did not commit: ${outcome.reasonCode}`);
  }
  return {
    memoryId: outcome.memoryId,
    contentDigest: outcome.contentDigest,
    revision: outcome.revision,
    namespace,
    bodyPath: documentBodyPath(namespace, outcome.memoryId),
  };
}

/** Update an existing record body/metadata through writeValidated (new version). */
export function updateStorageRecord(
  runtime: Runtime,
  projectRoot: string,
  memoryId: string,
  body: string,
  overrides: Partial<DocumentWriteInput['metadata']> = {},
): SeededRecord {
  const binding = readProjectBinding(runtime.stateRoot, projectRoot);
  if (!binding) throw new Error('Expected a project binding');
  const namespace = projectNamespace(binding.projectId);
  return withStorageTransaction(runtime, projectRoot, ({ root, db, now }) => {
    const existing = db
      .prepare('SELECT * FROM memory_documents WHERE memory_id = ? LIMIT 1')
      .get(memoryId) as { revision: number; created_at: string } | undefined;
    if (!existing) throw new Error(`Unknown memoryId: ${memoryId}`);
    const input = testDocument(
      namespace,
      {
        memoryId,
        kind: 'distilled',
        retention: 'durable',
        createdAt: existing.created_at,
        updatedAt: now,
        ...overrides,
      },
      body,
    );
    const outcome = writeValidatedDocument(
      root,
      db,
      { ...input, expectedRevision: existing.revision },
      { now },
    );
    if (outcome.status !== 'committed') {
      throw new Error(`Update write did not commit: ${outcome.reasonCode}`);
    }
    return {
      memoryId: outcome.memoryId,
      contentDigest: outcome.contentDigest,
      revision: outcome.revision,
      namespace,
      bodyPath: documentBodyPath(namespace, memoryId),
    };
  });
}

export interface BundleResourceInput {
  path: string;
  content: string;
  role?: BackupContentClass;
}

function defaultRole(path: string): BackupContentClass {
  if (path.startsWith('records/')) return 'durable';
  if (path.startsWith('content/')) return 'durable';
  if (path.startsWith('profiles/')) return 'profile';
  if (path === 'control/deletions.json') return 'deletion-controls';
  if (path.startsWith('transfer/')) return 'transfer-brief';
  if (path.startsWith('_archive/')) return 'closed-history';
  return 'sensitive-history';
}

export interface BundleProjectInput {
  projectId?: string;
  displayName?: string;
  remoteAliases?: string[];
  scope?: 'project' | 'global';
  includeProfile?: boolean;
}

/** Write a structurally valid schema 2 bundle with full control over resources. */
export function writeSyncBundle(
  bundleRoot: string,
  resources: BundleResourceInput[],
  project: BundleProjectInput = {},
): ProjectBackupManifest {
  const listed = resources.map(({ path, content, role }) => ({
    path,
    role: role ?? defaultRole(path),
    encoding: 'utf8' as const,
    bytes: Buffer.byteLength(content, 'utf8'),
    sha256: sha256Text(content),
  }));
  const scope = project.scope ?? 'project';
  const manifest: ProjectBackupManifest = {
    format: 'kyrbis-project-backup',
    schemaVersion: 2,
    bundleId: `backup_${randomUUID()}`,
    scope,
    ...(scope === 'project'
      ? {
          project: {
            projectId: project.projectId ?? `prj_${randomUUID()}`,
            displayName: project.displayName ?? 'sync-source',
            remoteAliases: project.remoteAliases ?? [],
          },
        }
      : { global: { includeProfile: project.includeProfile ?? false } }),
    contentClasses: backupContentClasses.filter((role) =>
      listed.some((resource) => resource.role === role),
    ),
    sourceDigest: backupSourceDigest(listed),
    resources: listed,
    bundleDigest: '',
  };
  manifest.bundleDigest = backupBundleDigest(manifest);
  mkdirSync(join(bundleRoot, 'resources'), { recursive: true });
  for (const resource of resources) {
    const path = join(bundleRoot, 'resources', ...resource.path.split('/'));
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, resource.content);
  }
  writeFileSync(join(bundleRoot, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}

/** Export a managed project's storage through the public schema 2 writer. */
export function bundleFromStorage(
  runtime: Runtime,
  projectRoot: string,
  bundleRoot: string,
  options: { profile?: 'durable' | 'full'; includeSensitive?: boolean } = {},
): ProjectBackupManifest {
  return exportProjectBackup({
    runtime,
    projectRoot,
    output: bundleRoot,
    profile: options.profile ?? 'durable',
    includeSensitive: options.includeSensitive ?? false,
  });
}

/**
 * Sync requires an initialized managed target. Bind the target to the bundle
 * identity and return its central memory root.
 */
export function bindSyncTarget(runtime: Runtime, targetRoot: string, bundleRoot: string): string {
  const manifest = readJson<ProjectBackupManifest>(join(bundleRoot, 'manifest.json'));
  if (!manifest.project) throw new Error('Expected a project bundle');
  const binding = ensureProjectBinding({
    stateRoot: runtime.stateRoot,
    projectRoot: targetRoot,
    remoteUrls: [],
    projectId: manifest.project.projectId,
    identityHint: manifest.project,
  });
  initializeCentralStore(runtime);
  ensureCentralProjectRecord(runtime, binding.projectId);
  const memoryRoot = centralProjectMemoryRoot(runtime, binding.projectId);
  initializeStorageRoot(memoryRoot);
  return memoryRoot;
}

export function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, 'utf8')) as T;
}

/** Build a canonical record pair for hand-crafted bundles. */
export function recordPairResources(
  namespace: MemoryNamespace,
  memoryId: string,
  overrides: Partial<Omit<MemoryDocumentMetadata, 'contentDigest' | 'revision'>> = {},
  body = '# 结论\n\nFixture conclusion.\n',
): [BundleResourceInput, BundleResourceInput] {
  const base = testDocument(
    namespace,
    { kind: 'distilled', retention: 'durable', memoryId, ...overrides },
    body,
  ).metadata;
  const shared = {
    ...base,
    ...(overrides.parentContentDigest
      ? { parentContentDigest: overrides.parentContentDigest }
      : {}),
  };
  const contentDigest = documentContentDigest({ ...shared, revision: 1 }, body);
  const portable = { ...shared, contentDigest };
  return [
    {
      path: `records/${namespaceId(namespace)}/${memoryId}.json`,
      content: canonicalJsonFile(portable),
    },
    {
      path: documentBodyPath(namespace, memoryId),
      content: renderBodyDocument(memoryId, body),
    },
  ];
}
