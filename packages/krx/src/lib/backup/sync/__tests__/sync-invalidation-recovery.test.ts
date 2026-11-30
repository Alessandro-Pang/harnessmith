import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import {
  bindSyncTarget,
  bundleFromStorage,
  seedStorageFinding,
  syncFixture,
  updateStorageRecord,
} from '../../../../__tests__/helpers/backup-sync.js';
import { readProjectBinding } from '../../../memory/project/project-registry-files.js';
import type { MemoryNamespace } from '../../../memory/storage/memory-identity.js';
import {
  readVerificationRecord,
  writeVerificationRecord,
} from '../../../memory/verification/verification-store.js';
import {
  memorySearchCacheKey,
  memorySearchIndexPath,
} from '../../../search/memory/memory-search-contract.js';
import { searchMemoryStorage } from '../../../search/memory-search.js';
import { applyProjectBackupSync, planProjectBackupSync } from '../index.js';
import { readSyncJournal } from '../records/sync-journal.js';
import { armSyncTestFault, clearSyncTestFaults } from '../sync-test-faults.js';

/**
 * WP7 review item 2: postApplyInvalidation is a required idempotent stage.
 * It must complete before the journal reaches `complete`, and every replay
 * (recovery or completed) must verify/redo it — a crash between finalization
 * and invalidation can never leave a completed journal with stale derived
 * indexes or fresh verification evidence.
 */
function cachePathFor(runtime: ReturnType<typeof syncFixture>['targetRuntime'], projectId: string) {
  const key = memorySearchCacheKey({
    rootKind: 'project',
    namespaces: [`project:${projectId}`],
    disclosures: ['project', 'shared'],
    relevancePolicy: 'auto-inject',
  });
  return memorySearchIndexPath(runtime, key);
}

function seedVerification(
  runtime: ReturnType<typeof syncFixture>['targetRuntime'],
  targetRoot: string,
  namespace: MemoryNamespace,
  memoryId: string,
  contentDigest: string,
): void {
  const binding = readProjectBinding(runtime.stateRoot, targetRoot);
  if (!binding) throw new Error('Expected target binding');
  writeVerificationRecord(runtime.stateRoot, namespace, {
    schemaVersion: 1,
    memoryId,
    contentDigest,
    projectId: binding.projectId,
    workspaceId: binding.workspaceId ?? null,
    anchors: [
      { kind: 'reference', ref: 'test:invalidation', observedDigest: `sha256:${'a'.repeat(64)}` },
    ],
    state: 'fresh',
    verifiedAt: '2026-11-30T00:00:00.000Z',
    evidenceRef: 'evidence:test-invalidation',
  });
}

describe('sync invalidation is a required idempotent stage', () => {
  test('a crash after finalization recovers invalidation before complete', () => {
    const { runtime, targetRuntime, sourceRoot, targetRoot, root } = syncFixture();
    const seeded = seedStorageFinding(runtime, sourceRoot);
    const bundle1 = join(root, 'bundle1');
    bundleFromStorage(runtime, sourceRoot, bundle1);
    bindSyncTarget(targetRuntime, targetRoot, bundle1);
    const first = planProjectBackupSync({
      runtime: targetRuntime,
      bundleRoot: bundle1,
      projectRoot: targetRoot,
    });
    applyProjectBackupSync({
      runtime: targetRuntime,
      bundleRoot: bundle1,
      projectRoot: targetRoot,
      proposalId: first.proposalId,
    });
    const projectId = seeded.namespace.slice('project:'.length);

    // Derived world exists on the receiving device: a search cache and fresh
    // verification evidence for the received record.
    searchMemoryStorage(targetRuntime, targetRoot, 'memory', {
      mode: 'fulltext',
      refreshIndex: true,
    });
    const cachePath = cachePathFor(targetRuntime, projectId);
    expect(existsSync(cachePath)).toBe(true);
    seedVerification(
      targetRuntime,
      targetRoot,
      seeded.namespace,
      seeded.memoryId,
      seeded.contentDigest,
    );

    updateStorageRecord(runtime, sourceRoot, seeded.memoryId, '# 结论\n\nUpdated memory v2.\n');
    const bundle2 = join(root, 'bundle2');
    bundleFromStorage(runtime, sourceRoot, bundle2);
    const second = planProjectBackupSync({
      runtime: targetRuntime,
      bundleRoot: bundle2,
      projectRoot: targetRoot,
    });
    armSyncTestFault('post-apply-invalidation');
    try {
      expect(() =>
        applyProjectBackupSync({
          runtime: targetRuntime,
          bundleRoot: bundle2,
          projectRoot: targetRoot,
          proposalId: second.proposalId,
        }),
      ).toThrow();
    } finally {
      clearSyncTestFaults();
    }
    // The journal must not claim complete while invalidation is outstanding.
    expect(readSyncJournal(targetRuntime.stateRoot, second.proposalId)?.status).not.toBe(
      'complete',
    );

    const replay = applyProjectBackupSync({
      runtime: targetRuntime,
      bundleRoot: bundle2,
      projectRoot: targetRoot,
      proposalId: second.proposalId,
    });
    expect(replay.status).toBe('complete');
    expect(readSyncJournal(targetRuntime.stateRoot, second.proposalId)?.status).toBe('complete');
    expect(existsSync(cachePath)).toBe(false);
    const verification = readVerificationRecord(
      targetRuntime.stateRoot,
      seeded.namespace,
      seeded.memoryId,
    );
    expect(verification?.state).toBe('unverified');
    expect(verification?.reasonCode).toBe('sync-applied');
  });

  test('a completed replay re-invalidates a rebuilt search cache', () => {
    const { runtime, targetRuntime, sourceRoot, targetRoot, root } = syncFixture();
    const seeded = seedStorageFinding(runtime, sourceRoot);
    const bundleRoot = join(root, 'bundle');
    bundleFromStorage(runtime, sourceRoot, bundleRoot);
    bindSyncTarget(targetRuntime, targetRoot, bundleRoot);
    const proposal = planProjectBackupSync({
      runtime: targetRuntime,
      bundleRoot,
      projectRoot: targetRoot,
    });
    applyProjectBackupSync({
      runtime: targetRuntime,
      bundleRoot,
      projectRoot: targetRoot,
      proposalId: proposal.proposalId,
    });
    const projectId = seeded.namespace.slice('project:'.length);
    // A later search rebuilds the derived cache; replaying the completed
    // proposal must invalidate it again (idempotent required stage).
    searchMemoryStorage(targetRuntime, targetRoot, 'memory', {
      mode: 'fulltext',
      refreshIndex: true,
    });
    const cachePath = cachePathFor(targetRuntime, projectId);
    expect(existsSync(cachePath)).toBe(true);
    const replay = applyProjectBackupSync({
      runtime: targetRuntime,
      bundleRoot,
      projectRoot: targetRoot,
      proposalId: proposal.proposalId,
    });
    expect(replay.status).toBe('complete');
    expect(existsSync(cachePath)).toBe(false);
  });
});
