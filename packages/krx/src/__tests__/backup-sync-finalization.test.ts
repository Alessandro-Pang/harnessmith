import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { applyProjectBackupSync, planProjectBackupSync } from '../lib/backup/sync/index.js';
import { readSyncBase } from '../lib/backup/sync/sync-base.js';
import { readSyncJournal } from '../lib/backup/sync/sync-journal.js';
import { armSyncTestFault, clearSyncTestFaults } from '../lib/backup/sync/sync-test-faults.js';
import {
  bindSyncTarget,
  bundleFromStorage,
  seedStorageFinding,
  syncFixture,
  updateStorageRecord,
} from './helpers/backup-sync.js';

describe('sync base finalization (design §3.6.4)', () => {
  test('applied base advances on receive; published stays null without a push', () => {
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
    const base = readSyncBase(
      targetRuntime.stateRoot,
      'project',
      seeded.namespace.slice('project:'.length),
    );
    expect(base?.applied?.bundleDigest).toBe(proposal.bundleDigest);
    expect(base?.published).toBeNull();
  });

  test('a base write fault leaves records-committed and retry only finalises', () => {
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
    const projectId = seeded.namespace.slice('project:'.length);
    expect(readSyncJournal(targetRuntime.stateRoot, proposal.proposalId)?.status).toBe(
      'records-committed',
    );
    expect(readSyncBase(targetRuntime.stateRoot, 'project', projectId)?.applied ?? null).toBeNull();
    const retry = applyProjectBackupSync({
      runtime: targetRuntime,
      bundleRoot,
      projectRoot: targetRoot,
      proposalId: proposal.proposalId,
    });
    expect(retry.status).toBe('complete');
    expect(readSyncBase(targetRuntime.stateRoot, 'project', projectId)?.applied?.bundleDigest).toBe(
      proposal.bundleDigest,
    );
    expect(readSyncJournal(targetRuntime.stateRoot, proposal.proposalId)?.status).toBe('complete');
  });

  test('a rejected record apply never advances the applied base', () => {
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
    const baseBefore = readSyncBase(targetRuntime.stateRoot, 'project', projectId)?.applied
      ?.bundleDigest;
    // Diverge both sides so the next bundle conflicts.
    updateStorageRecord(targetRuntime, targetRoot, seeded.memoryId, '# 结论\n\nTarget.\n');
    updateStorageRecord(runtime, sourceRoot, seeded.memoryId, '# 结论\n\nSource.\n');
    const bundle2 = join(root, 'bundle2');
    bundleFromStorage(runtime, sourceRoot, bundle2);
    const replan = planProjectBackupSync({
      runtime: targetRuntime,
      bundleRoot: bundle2,
      projectRoot: targetRoot,
    });
    expect(() =>
      applyProjectBackupSync({
        runtime: targetRuntime,
        bundleRoot: bundle2,
        projectRoot: targetRoot,
        proposalId: replan.proposalId,
      }),
    ).toThrow(/conflict/i);
    expect(readSyncBase(targetRuntime.stateRoot, 'project', projectId)?.applied?.bundleDigest).toBe(
      baseBefore,
    );
  });
});
