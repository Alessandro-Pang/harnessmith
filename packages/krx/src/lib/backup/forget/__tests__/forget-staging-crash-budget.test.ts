import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import {
  bindSyncTarget,
  bundleFromStorage,
  recordPairResources,
  seedStorageFinding,
  syncFixture,
  updateStorageRecord,
  writeSyncBundle,
} from '../../../../__tests__/helpers/backup-sync.js';
import { first } from '../../../../__tests__/helpers/harness.js';
import { centralProjectMemoryRoot } from '../../../memory/project/central-store.js';
import { backupRegistryRoot } from '../../../memory/project/project-registry-files.js';
import { canonicalJsonFile } from '../../../memory/storage/canonical-json.js';
import { newMemoryId } from '../../../memory/storage/memory-identity.js';
import { applyProjectBackupSync, planProjectBackupSync } from '../../sync/index.js';
import { syncStagingDir, syncStateRoot } from '../../sync/sync-paths.js';
import { armSyncTestFault, clearSyncTestFaults } from '../../sync/sync-test-faults.js';
import { applyForget } from '../forget-apply.js';
import { planForget } from '../forget-plan.js';

/**
 * Re-review item 2: a staging copy whose resources were written but whose
 * proposal was not (a real mid-staging crash) must fail closed instead of
 * being skipped, and every directory/fetch scan that reaches its budget must
 * block with recovery-required instead of silently truncating.
 */
const markerOne = 'OrphanStagingMarker12345';
const markerTwo = 'OrphanStagingMarker67890';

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
      if (/\.db(-wal|-shm)?$/.test(file)) continue;
      if (statSync(file).size > 4 * 1024 * 1024) continue;
      const content = readFileSync(file, 'utf8');
      expect(content.includes(markerOne), `residue in ${file}`).toBe(false);
      expect(content.includes(markerTwo), `residue in ${file}`).toBe(false);
    }
  }
}

describe('forget staging crash and scan budgets', () => {
  test('resources written without a proposal block forget, then recover to zero residue', () => {
    const { runtime, targetRuntime, sourceRoot, targetRoot, root } = syncFixture();
    const seeded = seedStorageFinding(runtime, sourceRoot, {}, `# 结论\n\n${markerOne} content.\n`);
    const bundle1 = join(root, 'bundle1');
    bundleFromStorage(runtime, sourceRoot, bundle1);
    const targetMemory = centralProjectMemoryRoot(
      targetRuntime,
      seeded.namespace.slice('project:'.length),
    );
    bindSyncTarget(targetRuntime, targetRoot, bundle1);
    const firstSync = planProjectBackupSync({
      runtime: targetRuntime,
      bundleRoot: bundle1,
      projectRoot: targetRoot,
    });
    applyProjectBackupSync({
      runtime: targetRuntime,
      bundleRoot: bundle1,
      projectRoot: targetRoot,
      proposalId: firstSync.proposalId,
    });
    expect(existsSync(join(targetMemory, seeded.bodyPath))).toBe(true);

    // Real crash: an updated bundle's staging resources are fully written,
    // proposal.json is not. The orphaned copy carries the newer sensitive body.
    updateStorageRecord(runtime, sourceRoot, seeded.memoryId, `# 结论\n\n${markerTwo} v2.\n`);
    const bundle2 = join(root, 'bundle2');
    bundleFromStorage(runtime, sourceRoot, bundle2);
    armSyncTestFault('staging-resources-written');
    try {
      expect(() =>
        planProjectBackupSync({
          runtime: targetRuntime,
          bundleRoot: bundle2,
          projectRoot: targetRoot,
        }),
      ).toThrow(/Injected sync fault/);
    } finally {
      clearSyncTestFaults();
    }
    const stagingRoot = join(syncStateRoot(targetRuntime.stateRoot), 'staging');
    const orphans = readdirSync(stagingRoot).filter(
      (dir) => !existsSync(join(stagingRoot, dir, 'proposal.json')),
    );
    expect(orphans.length).toBe(1);
    const orphan = join(stagingRoot, first(orphans));
    expect(existsSync(join(orphan, 'resources'))).toBe(true);

    const request = { memoryIds: [seeded.memoryId] };
    const plan = planForget(targetRuntime, targetRoot, request);
    expect(plan.conflicts.some((conflict) => conflict.reasonCode === 'recovery-required')).toBe(
      true,
    );
    expect(() =>
      applyForget({
        runtime: targetRuntime,
        projectRoot: targetRoot,
        request,
        proposalId: plan.proposalId,
      }),
    ).toThrow(/Forget has conflicts: .*recovery-required/);
    expect(existsSync(join(targetMemory, seeded.bodyPath))).toBe(true);

    // Recovery through the production re-plan completes the same staging copy;
    // forget then cleans it and leaves zero content-level residue.
    const repaired = planProjectBackupSync({
      runtime: targetRuntime,
      bundleRoot: bundle2,
      projectRoot: targetRoot,
    });
    expect(
      existsSync(
        join(syncStagingDir(targetRuntime.stateRoot, repaired.proposalId), 'proposal.json'),
      ),
    ).toBe(true);
    const forgetPlan = planForget(targetRuntime, targetRoot, request);
    expect(forgetPlan.conflicts).toEqual([]);
    const result = applyForget({
      runtime: targetRuntime,
      projectRoot: targetRoot,
      request,
      proposalId: forgetPlan.proposalId,
    });
    expect(result.status).toBe('complete');
    expect(existsSync(orphan)).toBe(false);
    assertNoBodyResidue([targetRuntime.stateRoot, targetMemory]);
  });

  test('a pending forget crash replay blocks on an unverifiable staging copy', () => {
    const { runtime, sourceRoot, root } = syncFixture();
    const firstTarget = seedStorageFinding(
      runtime,
      sourceRoot,
      {},
      `# 结论\n\n${markerOne} content.\n`,
    );
    const secondTarget = seedStorageFinding(
      runtime,
      sourceRoot,
      { title: 'Second forget target' },
      `# 结论\n\n${markerTwo} content.\n`,
    );
    const bundleRoot = join(root, 'bundle');
    bundleFromStorage(runtime, sourceRoot, bundleRoot);
    const request = { memoryIds: [firstTarget.memoryId, secondTarget.memoryId] };
    const plan = planForget(runtime, sourceRoot, request);
    armSyncTestFault('forget-target-committed', { times: 1 });
    try {
      expect(() =>
        applyForget({ runtime, projectRoot: sourceRoot, request, proposalId: plan.proposalId }),
      ).toThrow(/Injected sync fault/);
    } finally {
      clearSyncTestFaults();
    }
    // A real mid-staging crash afterwards leaves an orphaned copy of both bodies.
    armSyncTestFault('staging-resources-written');
    try {
      expect(() => planProjectBackupSync({ runtime, projectRoot: sourceRoot, bundleRoot })).toThrow(
        /Injected sync fault/,
      );
    } finally {
      clearSyncTestFaults();
    }
    expect(() =>
      applyForget({ runtime, projectRoot: sourceRoot, request, proposalId: plan.proposalId }),
    ).toThrow(/recovery-required/);

    // Repair the staging through the production re-plan; replay then finishes
    // the authorized cleanup with zero content-level residue.
    planProjectBackupSync({ runtime, projectRoot: sourceRoot, bundleRoot });
    const replay = applyForget({
      runtime,
      projectRoot: sourceRoot,
      request,
      proposalId: plan.proposalId,
    });
    expect(replay.status).toBe('complete');
    expect(replay.forgottenKeys.length).toBe(2);
    assertNoBodyResidue([
      runtime.stateRoot,
      centralProjectMemoryRoot(runtime, firstTarget.namespace.slice('project:'.length)),
    ]);
  });

  test('more than 512 staging directories block with recovery-required', () => {
    const { runtime, sourceRoot } = syncFixture();
    const seeded = seedStorageFinding(runtime, sourceRoot);
    const stagingRoot = join(syncStateRoot(runtime.stateRoot), 'staging');
    mkdirSync(stagingRoot, { recursive: true });
    for (let index = 0; index < 513; index += 1) {
      mkdirSync(join(stagingRoot, `dir-${index}`));
    }
    const request = { memoryIds: [seeded.memoryId] };
    const plan = planForget(runtime, sourceRoot, request);
    expect(
      plan.conflicts.some(
        (conflict) =>
          conflict.path === 'sync-staging' && conflict.reasonCode === 'recovery-required',
      ),
    ).toBe(true);
    expect(() =>
      applyForget({ runtime, projectRoot: sourceRoot, request, proposalId: plan.proposalId }),
    ).toThrow(/Forget has conflicts: .*recovery-required/);
  });

  test('more than 512 fetch caches block with recovery-required even when all are clean', () => {
    const { runtime, sourceRoot, root } = syncFixture();
    const seeded = seedStorageFinding(runtime, sourceRoot);
    const otherBundle = join(root, 'other-bundle');
    writeSyncBundle(otherBundle, recordPairResources('global', newMemoryId()), { scope: 'global' });
    const fetches = join(backupRegistryRoot(runtime.stateRoot), 'fetches');
    mkdirSync(fetches, { recursive: true });
    for (let index = 0; index < 513; index += 1) {
      cpSync(otherBundle, join(fetches, `cache-${index}`), { recursive: true });
    }
    const request = { memoryIds: [seeded.memoryId] };
    const plan = planForget(runtime, sourceRoot, request);
    expect(
      plan.conflicts.some(
        (conflict) =>
          conflict.path === 'git-fetch-cache' && conflict.reasonCode === 'recovery-required',
      ),
    ).toBe(true);
    expect(() =>
      applyForget({ runtime, projectRoot: sourceRoot, request, proposalId: plan.proposalId }),
    ).toThrow(/Forget has conflicts: .*recovery-required/);
  });

  test('more than 512 restore journals block with recovery-required', () => {
    const { runtime, sourceRoot } = syncFixture();
    const seeded = seedStorageFinding(runtime, sourceRoot);
    const restores = join(backupRegistryRoot(runtime.stateRoot), 'restores');
    mkdirSync(restores, { recursive: true });
    for (let index = 0; index < 513; index += 1) {
      writeFileSync(
        join(restores, `journal-${index}.json`),
        canonicalJsonFile({ appliedKeys: [] }),
      );
    }
    const request = { memoryIds: [seeded.memoryId] };
    const plan = planForget(runtime, sourceRoot, request);
    expect(
      plan.conflicts.some(
        (conflict) =>
          conflict.path === 'restore-journals' && conflict.reasonCode === 'recovery-required',
      ),
    ).toBe(true);
    expect(() =>
      applyForget({ runtime, projectRoot: sourceRoot, request, proposalId: plan.proposalId }),
    ).toThrow(/Forget has conflicts: .*recovery-required/);
  });

  test('non-empty staging without a proposal blocks even when it carries no target', () => {
    const { runtime, sourceRoot } = syncFixture();
    const seeded = seedStorageFinding(runtime, sourceRoot);
    const orphan = join(syncStateRoot(runtime.stateRoot), 'staging', 'unrelated-orphan');
    mkdirSync(orphan, { recursive: true });
    writeFileSync(join(orphan, 'resources-note.txt'), 'unrelated bytes');
    const request = { memoryIds: [seeded.memoryId] };
    const plan = planForget(runtime, sourceRoot, request);
    expect(
      plan.conflicts.some(
        (conflict) =>
          conflict.path === 'sync-staging/unrelated-orphan' &&
          conflict.reasonCode === 'recovery-required',
      ),
    ).toBe(true);
    expect(() =>
      applyForget({ runtime, projectRoot: sourceRoot, request, proposalId: plan.proposalId }),
    ).toThrow(/Forget has conflicts: .*recovery-required/);
  });
});
