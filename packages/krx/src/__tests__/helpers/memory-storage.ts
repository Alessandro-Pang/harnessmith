import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished } from 'vitest';
import { conclusionSemanticDigest } from '../../lib/memory/storage/memory-digest.js';
import {
  documentBodyPath,
  type MemoryNamespace,
  newMemoryId,
  projectNamespace,
} from '../../lib/memory/storage/memory-identity.js';
import { initializeStorageRoot } from '../../lib/memory/storage/storage-layout.js';
import { initializeProjectStorage } from '../../lib/memory/storage/storage-transaction.js';
import type { DocumentWriteInput } from '../../lib/memory/storage/write/write-validated.js';
import type { Runtime } from '../../types.js';
import { harnessRuntime } from './harness.js';

/**
 * Isolated schema 2 central fixtures. Never touches the repository's own
 * legacy `.agent-docs`; every root lives in a fresh temporary directory.
 */
export interface StorageFixture {
  root: string;
  runtime: Runtime;
  projectRoot: string;
  memoryRoot: string;
  projectId: string;
  namespace: MemoryNamespace;
  globalRoot: string;
}

export function storageFixture(): StorageFixture {
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-storage-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const storeRoot = join(root, 'central-store');
  const runtime = harnessRuntime(root, { projectMemoryStore: storeRoot });
  const projectRoot = join(root, 'checkout');
  mkdirSync(projectRoot, { recursive: true });
  const initialized = initializeProjectStorage(runtime, projectRoot);
  return {
    root,
    runtime,
    projectRoot,
    memoryRoot: initialized.root,
    projectId: initialized.projectId,
    namespace: projectNamespace(initialized.projectId),
    globalRoot: runtime.memoryHome,
  };
}

export function globalStorageFixture(): { root: string; runtime: Runtime; globalRoot: string } {
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-global-storage-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const runtime = harnessRuntime(root);
  initializeStorageRoot(runtime.memoryHome);
  return { root, runtime, globalRoot: runtime.memoryHome };
}

export const frozenNow = '2026-11-29T00:00:00.000Z';

/** Valid schema 2 write input for tests; override any metadata field. */
export function testDocument(
  namespace: MemoryNamespace,
  overrides: Partial<DocumentWriteInput['metadata']> = {},
  body = '# 结论\n\nFixture conclusion.\n',
): DocumentWriteInput {
  const memoryId = overrides.memoryId ?? newMemoryId();
  const conclusion = body.trim();
  return {
    metadata: {
      schemaVersion: 2,
      memoryId,
      type: 'finding',
      kind: 'working',
      status: 'active',
      title: 'Fixture finding',
      summary: 'Fixture summary',
      namespace,
      disclosure: 'project',
      relevance: { paths: [], workstreams: [], sessions: [] },
      sourceRefs: ['test:fixture'],
      createdAt: frozenNow,
      updatedAt: frozenNow,
      bodyPath: documentBodyPath(namespace, memoryId),
      semanticDigest: conclusionSemanticDigest('finding', conclusion),
      ...overrides,
    },
    body,
  };
}
