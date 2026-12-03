import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import {
  bindSyncTarget,
  bundleFromStorage,
  seedStorageFinding,
  syncFixture,
} from '../../../../__tests__/helpers/backup-sync.js';
import { initialGitBackupState, writeGitBackupState } from '../../git/git-backup-store.js';
import { successfulState } from '../../git/run/git-backup-run-state.js';
import { applyProjectBackupSync, planProjectBackupSync } from '../index.js';
import { readSyncBase, withSyncBaseLock } from '../sync-base.js';
import { armSyncTestBarrier, clearSyncTestFaults } from '../sync-test-faults.js';

/**
 * WP7 review item 1: every published/applied base update must hold the same
 * per-scope/device base lock, so an interleaved read-modify-write can never
 * drop the other section. Lock order: git operation lock → Memory root lock →
 * sync base lock (innermost); a concurrent mutation fails closed.
 */
describe('sync base shared mutation lock', () => {
  test('a published update interleaved into finalization is rejected, never lost', () => {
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
    const projectId = seeded.namespace.slice('project:'.length);
    const state = initialGitBackupState(projectId, join(root, 'remote.git'));
    writeGitBackupState(targetRuntime.stateRoot, state);
    const publication = {
      projectRoot: targetRoot,
      bundleId: proposal.bundleId,
      sourceDigest: proposal.sourceDigest,
      bundleDigest: proposal.bundleDigest,
      ref: `devices/${state.deviceId}/main`,
      commit: 'a'.repeat(40),
      entries: {},
    };
    const runId = randomUUID();

    // Barrier: while the applied-base update is between its read and write,
    // a real published-base update must fail closed on the same base lock.
    armSyncTestBarrier('before-base-committed', () => {
      expect(() => successfulState(targetRuntime, state, runId, publication)).toThrow(
        /another process/,
      );
    });
    try {
      const result = applyProjectBackupSync({
        runtime: targetRuntime,
        bundleRoot,
        projectRoot: targetRoot,
        proposalId: proposal.proposalId,
      });
      expect(result.status).toBe('complete');
    } finally {
      clearSyncTestFaults();
    }

    // Once the lock is free the published update succeeds, and both sections
    // survive: no lost update in either direction.
    successfulState(targetRuntime, state, runId, publication);
    const base = readSyncBase(targetRuntime.stateRoot, 'project', projectId);
    expect(base?.applied?.bundleDigest).toBe(proposal.bundleDigest);
    expect(base?.published?.remoteCommit).toBe('a'.repeat(40));
    expect(base?.published?.bundleDigest).toBe(proposal.bundleDigest);
  });

  test('published and applied updates fail closed while the base lock is held', () => {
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
    const projectId = seeded.namespace.slice('project:'.length);
    const state = initialGitBackupState(projectId, join(root, 'remote.git'));
    writeGitBackupState(targetRuntime.stateRoot, state);
    const publication = {
      projectRoot: targetRoot,
      bundleId: proposal.bundleId,
      sourceDigest: proposal.sourceDigest,
      bundleDigest: proposal.bundleDigest,
      ref: `devices/${state.deviceId}/main`,
      commit: 'b'.repeat(40),
      entries: {},
    };

    withSyncBaseLock(targetRuntime.stateRoot, 'project', projectId, () => {
      expect(() =>
        applyProjectBackupSync({
          runtime: targetRuntime,
          bundleRoot,
          projectRoot: targetRoot,
          proposalId: proposal.proposalId,
        }),
      ).toThrow(/another process/);
      expect(() => successfulState(targetRuntime, state, randomUUID(), publication)).toThrow(
        /another process/,
      );
    });

    // After release, the same proposal recovers and completes.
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
  });
});
