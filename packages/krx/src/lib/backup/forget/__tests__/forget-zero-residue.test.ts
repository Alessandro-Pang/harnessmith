import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import {
  bindSyncTarget,
  bundleFromStorage,
  seedStorageFinding,
  syncFixture,
  updateStorageRecord,
} from '../../../../__tests__/helpers/backup-sync.js';
import { centralProjectMemoryRoot } from '../../../memory/project/central-store.js';
import { backupRegistryRoot } from '../../../memory/project/project-registry-files.js';
import {
  memorySearchCacheKey,
  memorySearchIndexPath,
} from '../../../search/memory/memory-search-contract.js';
import { searchMemoryStorage } from '../../../search/memory-search.js';
import { applyProjectBackupSync, planProjectBackupSync } from '../../sync/index.js';
import { armSyncTestFault, clearSyncTestFaults } from '../../sync/sync-test-faults.js';
import { applyForget } from '../forget-apply.js';
import { planForget } from '../forget-plan.js';

/**
 * WP7 review item 5: forget must leave zero content-level residue in
 * rebuildable copies — completed/pending/conflict sync staging, fetch caches
 * and every derived search cache — or block with recovery-required when a
 * copy is needed for an in-flight recovery.
 */
const markerOne = 'SecretResidueMarker12345';
const markerTwo = 'SecretResidueMarker67890';

function walkFiles(root: string): string[] {
  if (!existsSync(root)) return [];
  const files: string[] = [];
  const queue = [root];
  while (queue.length > 0) {
    const dir = queue.pop() as string;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        queue.push(path);
        continue;
      }
      if (entry.isFile()) files.push(path);
    }
  }
  return files;
}

function assertNoBodyResidue(roots: string[]): void {
  for (const root of roots) {
    for (const file of walkFiles(root)) {
      // SQLite page internals are outside the file-copy contract; every
      // Markdown/JSON/cache copy must be gone.
      if (/\.db(-wal|-shm)?$/.test(file)) continue;
      if (statSync(file).size > 4 * 1024 * 1024) continue;
      const content = readFileSync(file, 'utf8');
      expect(content.includes(markerOne), `residue in ${file}`).toBe(false);
      expect(content.includes(markerTwo), `residue in ${file}`).toBe(false);
    }
  }
}

describe('forget zero-residue cleanup', () => {
  test('staging, fetch cache and non-default search caches are cleaned content-level', () => {
    const { runtime, targetRuntime, sourceRoot, targetRoot, root } = syncFixture();
    const seeded = seedStorageFinding(runtime, sourceRoot, {}, `# 结论\n\n${markerOne} content.\n`);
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
    const targetMemory = centralProjectMemoryRoot(targetRuntime, projectId);

    // A published fetch cache entry carries the full bundle bytes.
    const fetchEntry = 'c'.repeat(64);
    const fetchRoot = join(backupRegistryRoot(targetRuntime.stateRoot), 'fetches', fetchEntry);
    mkdirSync(fetchRoot, { recursive: true });
    cpSync(join(bundle1, 'manifest.json'), join(fetchRoot, 'manifest.json'));
    cpSync(join(bundle1, 'resources'), join(fetchRoot, 'resources'), { recursive: true });

    // A non-default disclosure search cache indexes the body text.
    searchMemoryStorage(targetRuntime, targetRoot, markerOne, {
      mode: 'fulltext',
      refreshIndex: true,
      disclosures: ['project'],
    });
    const nonDefaultKey = memorySearchCacheKey({
      rootKind: 'project',
      namespaces: [`project:${projectId}`],
      disclosures: ['project'],
      relevancePolicy: 'auto-inject',
    });
    const nonDefaultCache = memorySearchIndexPath(targetRuntime, nonDefaultKey);
    expect(existsSync(nonDefaultCache)).toBe(true);

    // A pending (never applied) staging copy carries a newer sensitive body.
    updateStorageRecord(runtime, sourceRoot, seeded.memoryId, `# 结论\n\n${markerTwo} v2.\n`);
    const bundle2 = join(root, 'bundle2');
    bundleFromStorage(runtime, sourceRoot, bundle2);
    const second = planProjectBackupSync({
      runtime: targetRuntime,
      bundleRoot: bundle2,
      projectRoot: targetRoot,
    });
    expect(second.conflicts).toEqual([]);

    const plan = planForget(targetRuntime, targetRoot, { memoryIds: [seeded.memoryId] });
    expect(plan.conflicts).toEqual([]);
    expect(plan.artifacts.bundles).toContain(`git-fetch-cache:${fetchEntry}`);
    expect(plan.artifacts.bundles.some((entry) => entry.startsWith('sync-staging:'))).toBe(true);

    const result = applyForget({
      runtime: targetRuntime,
      projectRoot: targetRoot,
      request: { memoryIds: [seeded.memoryId] },
      proposalId: plan.proposalId,
    });
    expect(result.status).toBe('complete');
    expect(existsSync(nonDefaultCache)).toBe(false);
    expect(existsSync(fetchRoot)).toBe(false);
    assertNoBodyResidue([targetRuntime.stateRoot, targetMemory]);
  });

  test('an in-flight records-committed staging copy blocks forget with recovery-required', () => {
    const { runtime, targetRuntime, sourceRoot, targetRoot, root } = syncFixture();
    const seeded = seedStorageFinding(runtime, sourceRoot, {}, `# 结论\n\n${markerOne} content.\n`);
    const bundleRoot = join(root, 'bundle');
    bundleFromStorage(runtime, sourceRoot, bundleRoot);
    bindSyncTarget(targetRuntime, targetRoot, bundleRoot);
    const proposal = planProjectBackupSync({
      runtime: targetRuntime,
      bundleRoot,
      projectRoot: targetRoot,
    });
    armSyncTestFault('before-base-committed');
    try {
      expect(() =>
        applyProjectBackupSync({
          runtime: targetRuntime,
          bundleRoot,
          projectRoot: targetRoot,
          proposalId: proposal.proposalId,
        }),
      ).toThrow(/finalization failed/);
    } finally {
      clearSyncTestFaults();
    }
    // The staging copy is required for recovery: forget must block, not delete.
    const plan = planForget(targetRuntime, targetRoot, { memoryIds: [seeded.memoryId] });
    expect(plan.conflicts.some((conflict) => conflict.reasonCode === 'recovery-required')).toBe(
      true,
    );
    expect(() =>
      applyForget({
        runtime: targetRuntime,
        projectRoot: targetRoot,
        request: { memoryIds: [seeded.memoryId] },
        proposalId: plan.proposalId,
      }),
    ).toThrow(/Forget has conflicts: .*recovery-required/);
    const targetMemory = centralProjectMemoryRoot(
      targetRuntime,
      seeded.namespace.slice('project:'.length),
    );
    expect(existsSync(join(targetMemory, seeded.bodyPath))).toBe(true);
  });
});
