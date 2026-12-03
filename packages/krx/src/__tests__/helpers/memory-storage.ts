import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { onTestFinished } from 'vitest';
import { rebuildCoreProjection } from '../../lib/memory/storage/core-projection.js';
import {
  conclusionSemanticDigest,
  documentContentDigest,
  renderBodyDocument,
} from '../../lib/memory/storage/memory-digest.js';
import {
  documentBodyPath,
  type MemoryNamespace,
  newMemoryId,
  projectNamespace,
} from '../../lib/memory/storage/memory-identity.js';
import { withImmediateTransaction } from '../../lib/memory/storage/storage-db.js';
import {
  initializeStorageRoot,
  storageDirectoryMode,
} from '../../lib/memory/storage/storage-layout.js';
import {
  replaceDocumentSources,
  upsertDocumentRow,
} from '../../lib/memory/storage/storage-rows.js';
import {
  initializeProjectStorage,
  withStorageTransaction,
} from '../../lib/memory/storage/storage-transaction.js';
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

/**
 * Bulk-seed genuinely consistent documents through the storage owners' own
 * digest/row/Core primitives in one transaction. Ids are deterministic and
 * ascending (`mem_000…000` …), so index order equals the `memory_id` keyset
 * order used by the bounded consistency pagination.
 */
export function bulkSeedDocuments(
  fixture: StorageFixture,
  count: number,
  overridesFor?: (index: number) => Partial<DocumentWriteInput['metadata']>,
): DocumentWriteInput[] {
  const inputs: DocumentWriteInput[] = [];
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db, now }) => {
    withImmediateTransaction(db, () => {
      for (let index = 0; index < count; index += 1) {
        const memoryId = `mem_${index.toString(16).padStart(32, '0')}`;
        const input = testDocument(
          fixture.namespace,
          { memoryId, title: `Bulk finding ${index}`, ...overridesFor?.(index) },
          `# 结论 ${index}\n\nFixture conclusion ${index}.\n`,
        );
        const metadata = {
          ...input.metadata,
          revision: 1,
          contentDigest: documentContentDigest(
            { ...input.metadata, revision: 1, contentDigest: '' },
            input.body,
          ),
        };
        const bodyFile = join(root, input.metadata.bodyPath);
        mkdirSync(dirname(bodyFile), { recursive: true, mode: storageDirectoryMode });
        writeFileSync(bodyFile, renderBodyDocument(input.metadata.memoryId, input.body), {
          mode: 0o600,
        });
        upsertDocumentRow(db, metadata);
        replaceDocumentSources(db, metadata.memoryId, metadata.sourceRefs);
        inputs.push(input);
      }
      rebuildCoreProjection(db, now);
    });
  });
  return inputs;
}
