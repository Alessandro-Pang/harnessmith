import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { applyProjectBackupSync, planProjectBackupSync } from '../lib/backup/sync/index.js';
import { readSyncBase } from '../lib/backup/sync/sync-base.js';
import { syncStagingDir } from '../lib/backup/sync/sync-contract.js';
import { readSyncJournal } from '../lib/backup/sync/sync-journal.js';
import { armSyncTestFault, clearSyncTestFaults } from '../lib/backup/sync/sync-test-faults.js';
import { openStorageDb } from '../lib/memory/storage/storage-db.js';
import {
  bindSyncTarget,
  bundleFromStorage,
  seedStorageFinding,
  syncFixture,
  updateStorageRecord,
} from './helpers/backup-sync.js';

function operationCount(memoryRoot: string): number {
  const db = openStorageDb(memoryRoot, { readOnly: true });
  try {
    return (
      db.prepare('SELECT COUNT(*) AS total FROM storage_operations').get() as { total: number }
    ).total;
  } finally {
    db.close();
  }
}

describe('schema 2 sync plan/apply', () => {
  test('round-trips a new record into an empty managed target and finalises the applied base', () => {
    const { runtime, targetRuntime, sourceRoot, targetRoot, root } = syncFixture();
    const seeded = seedStorageFinding(runtime, sourceRoot);
    const bundleRoot = join(root, 'bundle');
    bundleFromStorage(runtime, sourceRoot, bundleRoot);
    const targetMemory = bindSyncTarget(targetRuntime, targetRoot, bundleRoot);
    const proposal = planProjectBackupSync({
      runtime: targetRuntime,
      bundleRoot,
      projectRoot: targetRoot,
    });
    expect(proposal.schemaVersion).toBe(2);
    expect(proposal.records[0]?.action).toBe('initial-adoption');
    expect(proposal.conflicts).toEqual([]);
    const result = applyProjectBackupSync({
      runtime: targetRuntime,
      bundleRoot,
      projectRoot: targetRoot,
      proposalId: proposal.proposalId,
    });
    expect(result.status).toBe('complete');
    expect(result.appliedKeys).toEqual([`record:${seeded.namespace}:${seeded.memoryId}`]);
    const base = readSyncBase(
      targetRuntime.stateRoot,
      'project',
      seeded.namespace.slice('project:'.length),
    );
    expect(
      base?.applied?.entries[`record:${seeded.namespace}:${seeded.memoryId}`]?.contentDigest,
    ).toBe(seeded.contentDigest);
    expect(base?.published).toBeNull();
    const db = openStorageDb(targetMemory, { readOnly: true });
    try {
      const row = db
        .prepare('SELECT content_digest FROM memory_documents WHERE memory_id = ? LIMIT 1')
        .get(seeded.memoryId) as { content_digest: string };
      expect(row.content_digest).toBe(seeded.contentDigest);
    } finally {
      db.close();
    }
    expect(readSyncJournal(targetRuntime.stateRoot, proposal.proposalId)?.status).toBe('complete');
  });

  test('replay of a completed proposal is idempotent and already-present', () => {
    const { runtime, targetRuntime, sourceRoot, targetRoot, root } = syncFixture();
    seedStorageFinding(runtime, sourceRoot);
    const bundleRoot = join(root, 'bundle');
    bundleFromStorage(runtime, sourceRoot, bundleRoot);
    bindSyncTarget(targetRuntime, targetRoot, bundleRoot);
    const proposal = planProjectBackupSync({
      runtime: targetRuntime,
      bundleRoot,
      projectRoot: targetRoot,
    });
    const first = applyProjectBackupSync({
      runtime: targetRuntime,
      bundleRoot,
      projectRoot: targetRoot,
      proposalId: proposal.proposalId,
    });
    const replay = applyProjectBackupSync({
      runtime: targetRuntime,
      bundleRoot,
      projectRoot: targetRoot,
      proposalId: proposal.proposalId,
    });
    expect(replay.status).toBe('complete');
    expect(replay.appliedKeys).toEqual(first.appliedKeys);
    expect(replay.alreadyPresentKeys.length).toBe(1);
  });

  test('local-ahead is reported and never overwrites the local version', () => {
    const { runtime, targetRuntime, sourceRoot, targetRoot, root } = syncFixture();
    const seeded = seedStorageFinding(runtime, sourceRoot);
    const bundleRoot = join(root, 'bundle');
    bundleFromStorage(runtime, sourceRoot, bundleRoot);
    const targetMemory = bindSyncTarget(targetRuntime, targetRoot, bundleRoot);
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
    updateStorageRecord(
      targetRuntime,
      targetRoot,
      seeded.memoryId,
      '# 结论\n\nLocal ahead body.\n',
    );
    const replan = planProjectBackupSync({
      runtime: targetRuntime,
      bundleRoot,
      projectRoot: targetRoot,
    });
    expect(replan.records[0]?.action).toBe('local-ahead');
    const result = applyProjectBackupSync({
      runtime: targetRuntime,
      bundleRoot,
      projectRoot: targetRoot,
      proposalId: replan.proposalId,
    });
    expect(result.localAheadKeys.length).toBe(1);
    const db = openStorageDb(targetMemory, { readOnly: true });
    try {
      const row = db
        .prepare('SELECT content_digest FROM memory_documents WHERE memory_id = ? LIMIT 1')
        .get(seeded.memoryId) as { content_digest: string };
      expect(row.content_digest).not.toBe(seeded.contentDigest);
    } finally {
      db.close();
    }
  });

  test('both-changed conflicts reject the whole record apply and keep the old base', () => {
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
    updateStorageRecord(targetRuntime, targetRoot, seeded.memoryId, '# 结论\n\nTarget diverged.\n');
    updateStorageRecord(runtime, sourceRoot, seeded.memoryId, '# 结论\n\nSource diverged.\n');
    const bundle2 = join(root, 'bundle2');
    bundleFromStorage(runtime, sourceRoot, bundle2);
    const replan = planProjectBackupSync({
      runtime: targetRuntime,
      bundleRoot: bundle2,
      projectRoot: targetRoot,
    });
    expect(replan.conflicts.some((conflict) => conflict.reasonCode === 'both-changed')).toBe(true);
    expect(() =>
      applyProjectBackupSync({
        runtime: targetRuntime,
        bundleRoot: bundle2,
        projectRoot: targetRoot,
        proposalId: replan.proposalId,
      }),
    ).toThrow(/conflict/i);
    expect(
      readSyncBase(targetRuntime.stateRoot, 'project', seeded.namespace.slice('project:'.length))
        ?.applied?.bundleDigest,
    ).toBe(proposal.bundleDigest);
  });

  test('apply requires the exact proposal id and rejects stale proposals', () => {
    const { runtime, targetRuntime, sourceRoot, targetRoot, root } = syncFixture();
    seedStorageFinding(runtime, sourceRoot);
    const bundleRoot = join(root, 'bundle');
    bundleFromStorage(runtime, sourceRoot, bundleRoot);
    bindSyncTarget(targetRuntime, targetRoot, bundleRoot);
    planProjectBackupSync({ runtime: targetRuntime, bundleRoot, projectRoot: targetRoot });
    expect(() =>
      applyProjectBackupSync({
        runtime: targetRuntime,
        bundleRoot,
        projectRoot: targetRoot,
        proposalId: `sha256:${'f'.repeat(64)}`,
      }),
    ).toThrow(/stale|changed|no longer applicable/);
  });

  test('crash between records-committed and base-committed replays without rewriting', () => {
    const { runtime, targetRuntime, sourceRoot, targetRoot, root } = syncFixture();
    const seeded = seedStorageFinding(runtime, sourceRoot);
    const bundleRoot = join(root, 'bundle');
    bundleFromStorage(runtime, sourceRoot, bundleRoot);
    const targetMemory = bindSyncTarget(targetRuntime, targetRoot, bundleRoot);
    const proposal = planProjectBackupSync({
      runtime: targetRuntime,
      bundleRoot,
      projectRoot: targetRoot,
    });
    armSyncTestFault('after-records-committed');
    try {
      expect(() =>
        applyProjectBackupSync({
          runtime: targetRuntime,
          bundleRoot,
          projectRoot: targetRoot,
          proposalId: proposal.proposalId,
        }),
      ).toThrow();
    } finally {
      clearSyncTestFaults();
    }
    expect(readSyncJournal(targetRuntime.stateRoot, proposal.proposalId)?.status).toBe(
      'records-committed',
    );
    expect(
      readSyncBase(targetRuntime.stateRoot, 'project', seeded.namespace.slice('project:'.length))
        ?.applied ?? null,
    ).toBeNull();
    const operationsBefore = operationCount(targetMemory);
    const bodyPath = join(targetMemory, seeded.bodyPath);
    const bodyBefore = readFileSync(bodyPath, 'utf8');
    const replay = applyProjectBackupSync({
      runtime: targetRuntime,
      bundleRoot,
      projectRoot: targetRoot,
      proposalId: proposal.proposalId,
    });
    expect(replay.status).toBe('complete');
    expect(operationCount(targetMemory)).toBe(operationsBefore);
    expect(readFileSync(bodyPath, 'utf8')).toBe(bodyBefore);
    expect(
      readSyncBase(targetRuntime.stateRoot, 'project', seeded.namespace.slice('project:'.length))
        ?.applied?.entries[`record:${seeded.namespace}:${seeded.memoryId}`]?.contentDigest,
    ).toBe(seeded.contentDigest);
    expect(readSyncJournal(targetRuntime.stateRoot, proposal.proposalId)?.status).toBe('complete');
    expect(existsSync(bodyPath)).toBe(true);
  });

  test('tampered staging fails closed before any write', () => {
    const { runtime, targetRuntime, sourceRoot, targetRoot, root } = syncFixture();
    const seeded = seedStorageFinding(runtime, sourceRoot);
    const bundleRoot = join(root, 'bundle');
    bundleFromStorage(runtime, sourceRoot, bundleRoot);
    const targetMemory = bindSyncTarget(targetRuntime, targetRoot, bundleRoot);
    const proposal = planProjectBackupSync({
      runtime: targetRuntime,
      bundleRoot,
      projectRoot: targetRoot,
    });
    const stagedBody = join(
      syncStagingDir(targetRuntime.stateRoot, proposal.proposalId),
      'resources',
      ...seeded.bodyPath.split('/'),
    );
    expect(existsSync(stagedBody)).toBe(true);
    const original = readFileSync(stagedBody, 'utf8');
    writeFileSync(stagedBody, original.replace('durable', 'tampered'));
    expect(() =>
      applyProjectBackupSync({
        runtime: targetRuntime,
        bundleRoot,
        projectRoot: targetRoot,
        proposalId: proposal.proposalId,
      }),
    ).toThrow(/digest|staging/i);
    const db = openStorageDb(targetMemory, { readOnly: true });
    try {
      expect(
        db.prepare('SELECT COUNT(*) AS total FROM memory_documents').get() as { total: number },
      ).toEqual({ total: 0 });
    } finally {
      db.close();
    }
  });
});
