import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { sha256Prefixed as sha256Text } from '@harnessmith/shared/text/sha256';
import { onTestFinished } from 'vitest';
import { captureExperience } from '../../commands/memory/memory-experience.js';
import { captureFinding, type FindingOptions } from '../../commands/memory/memory-finding.js';
import {
  type BackupContentClass,
  backupBundleDigest,
  backupContentClasses,
  backupSourceDigest,
  type ProjectBackupManifest,
} from '../../lib/backup/bundle/backup-contract.js';
import { resolveMemoryRoot } from '../../lib/memory/core/memory-path.js';
import type { MemoryWriteResult } from '../../lib/memory/core/memory-write.js';
import { readProjectBinding } from '../../lib/memory/project/project-registry-files.js';
import { initializeProjectMemory } from '../../lib/project/project-memory.js';
import type { Runtime } from '../../types.js';
import { capturedIo, harnessRuntime } from './harness.js';

export interface SyncFixture {
  root: string;
  runtime: Runtime;
  sourceRoot: string;
  targetRoot: string;
}

export function syncFixture(prefix = 'harnessmith-backup-sync-'): SyncFixture {
  const root = mkdtempSync(join(tmpdir(), prefix));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const runtime = harnessRuntime(root);
  const sourceRoot = join(root, 'source-project');
  const targetRoot = join(root, 'target-project');
  mkdirSync(sourceRoot, { recursive: true });
  mkdirSync(targetRoot, { recursive: true });
  return { root, runtime, sourceRoot, targetRoot };
}

const baseFinding: FindingOptions = {
  kind: 'analysis',
  retention: 'durable',
  factClass: 'settled-fact',
  title: 'Keep sync allowlist explicit',
  conclusion: 'Only typed durable memory may cross device boundaries.',
  rationale: 'Untyped documents carry unverifiable identity.',
  application: 'Validate digest and schema before apply.',
  evidence: ['The allowlist regression suite covers typed documents.'],
  sourceRefs: ['docs/adr/0003-durable-memory-selective-sync.md'],
};

export function seedFinding(
  runtime: Runtime,
  projectRoot: string,
  overrides: Partial<FindingOptions> = {},
): MemoryWriteResult {
  return captureFinding(runtime, projectRoot, { ...baseFinding, ...overrides }, capturedIo());
}

export function seedExperience(
  runtime: Runtime,
  projectRoot: string,
  overrides: Partial<Parameters<typeof captureExperience>[2]> = {},
): MemoryWriteResult {
  return captureExperience(
    runtime,
    projectRoot,
    {
      kind: 'lesson',
      title: 'Stage before apply',
      conclusion: 'Remote content must be staged and validated before apply.',
      rationale: 'Direct checkout bypasses validation.',
      application: 'Materialize staging under device state.',
      evidence: ['Staging digest verification blocks tampered bundles.'],
      sourceRefs: ['docs/adr/0003-durable-memory-selective-sync.md'],
      ...overrides,
    },
    capturedIo(),
  );
}

export interface BundleResourceInput {
  path: string;
  content: string;
  role?: BackupContentClass;
}

function defaultRole(path: string): BackupContentClass {
  if (path.startsWith('distilled/')) return 'durable';
  if (path.startsWith('transfer/')) return 'transfer-brief';
  if (path.startsWith('_archive/')) return 'closed-history';
  return 'sensitive-history';
}

export interface BundleProjectInput {
  projectId?: string;
  displayName?: string;
  remoteAliases?: string[];
}

/** Write a structurally valid bundle with full control over resource content. */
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
  const manifest: ProjectBackupManifest = {
    format: 'harnessmith-project-backup',
    schemaVersion: 1,
    bundleId: `backup_${randomUUID()}`,
    project: {
      projectId: project.projectId ?? `prj_${randomUUID()}`,
      displayName: project.displayName ?? 'sync-source',
      remoteAliases: project.remoteAliases ?? [],
    },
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

/** Bundle every distilled document of a project memory root. */
export function bundleFromDistilled(
  memoryRoot: string,
  bundleRoot: string,
  project: BundleProjectInput = {},
): ProjectBackupManifest {
  const distilled = join(memoryRoot, 'distilled');
  const resources = readdirSync(distilled)
    .filter((name) => name.endsWith('.md'))
    .sort()
    .map((name) => ({
      path: `distilled/${name}`,
      content: readFileSync(join(distilled, name), 'utf8'),
    }));
  return writeSyncBundle(bundleRoot, resources, project);
}

/**
 * Sync requires an initialized central target. Bind the target to the bundle
 * identity and return its central memory root.
 */
export function bindSyncTarget(runtime: Runtime, targetRoot: string, bundleRoot: string): string {
  const manifest = readJson<ProjectBackupManifest>(join(bundleRoot, 'manifest.json'));
  initializeProjectMemory(runtime, targetRoot, {
    projectId: manifest.project.projectId,
    identityHint: manifest.project,
  });
  return resolveMemoryRoot(runtime, targetRoot);
}

/** Initialize a central sync target and return its projectId for bundle seeding. */
export function initSyncTarget(runtime: Runtime, targetRoot: string): string {
  initializeProjectMemory(runtime, targetRoot);
  const binding = readProjectBinding(runtime.stateRoot, targetRoot);
  if (!binding) throw new Error('Expected a target binding');
  return binding.projectId;
}

export function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, 'utf8')) as T;
}

/** Same typed identity (conclusion unchanged), different document bytes. */
export function evidenceVariant(content: string, marker: string): string {
  return `${content.trimEnd()}\n- ${marker}\n`;
}
