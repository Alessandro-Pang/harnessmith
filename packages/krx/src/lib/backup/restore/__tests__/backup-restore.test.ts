import { mkdirSync } from 'node:fs';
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
import { harnessRuntime } from '../../../../__tests__/helpers/harness.js';
import { centralProjectMemoryRoot } from '../../../memory/project/central-store.js';
import { readProjectBinding } from '../../../memory/project/project-registry-files.js';
import { canonicalJsonFile } from '../../../memory/storage/canonical-json.js';
import { openStorageDb } from '../../../memory/storage/storage-db.js';
import { initializeProjectStorage } from '../../../memory/storage/storage-transaction.js';
import {
  canonicalDeletionControls,
  type DeletionControlsFile,
  deletionControlDigest,
} from '../../bundle/backup-contract.js';
import { readSyncBase } from '../../sync/sync-base.js';
import { armSyncTestFault, clearSyncTestFaults } from '../../sync/sync-test-faults.js';
import {
  applyGlobalBackupRestore,
  applyProjectBackupRestore,
  planGlobalBackupRestore,
  planProjectBackupRestore,
} from '../backup-restore.js';

describe('schema 2 record restore', () => {
  test('restores into a fresh device, adopts the bundle identity and finalises base', () => {
    const { runtime, sourceRoot, root } = syncFixture();
    const seeded = seedStorageFinding(runtime, sourceRoot);
    const bundleRoot = join(root, 'bundle');
    bundleFromStorage(runtime, sourceRoot, bundleRoot);
    const targetRoot = join(root, 'fresh-device');
    mkdirSync(targetRoot, { recursive: true });
    const targetRuntime = harnessRuntime(join(root, 'restore-device'), {
      projectMemoryStore: join(root, 'restore-store'),
    });
    const proposal = planProjectBackupRestore({
      runtime: targetRuntime,
      bundleRoot,
      projectRoot: targetRoot,
    });
    expect(proposal.kind).toBe('records');
    expect(proposal.records[0]?.action).toBe('create');
    expect(proposal.revivalDisclosure).toBeTruthy();
    const result = applyProjectBackupRestore({
      runtime: targetRuntime,
      bundleRoot,
      projectRoot: targetRoot,
      proposalId: proposal.proposalId,
    });
    expect(result.status).toBe('complete');
    const binding = readProjectBinding(targetRuntime.stateRoot, targetRoot);
    expect(binding?.projectId).toBe(seeded.namespace.slice('project:'.length));
    if (!binding) throw new Error('Expected target project binding');
    const memoryRoot = centralProjectMemoryRoot(targetRuntime, binding.projectId);
    const db = openStorageDb(memoryRoot, { readOnly: true });
    try {
      const row = db
        .prepare('SELECT content_digest FROM memory_documents WHERE memory_id = ? LIMIT 1')
        .get(seeded.memoryId) as { content_digest: string };
      expect(row.content_digest).toBe(seeded.contentDigest);
    } finally {
      db.close();
    }
    expect(
      readSyncBase(targetRuntime.stateRoot, 'project', seeded.namespace.slice('project:'.length))
        ?.applied?.entries[`record:${seeded.namespace}:${seeded.memoryId}`]?.contentDigest,
    ).toBe(seeded.contentDigest);
  });

  test('restore replay is idempotent and crash before completion only finalises', () => {
    const { runtime, sourceRoot, root } = syncFixture();
    const seeded = seedStorageFinding(runtime, sourceRoot);
    const bundleRoot = join(root, 'bundle');
    bundleFromStorage(runtime, sourceRoot, bundleRoot);
    const targetRoot = join(root, 'fresh-device');
    mkdirSync(targetRoot, { recursive: true });
    const targetRuntime = harnessRuntime(join(root, 'restore-device'), {
      projectMemoryStore: join(root, 'restore-store'),
    });
    const proposal = planProjectBackupRestore({
      runtime: targetRuntime,
      bundleRoot,
      projectRoot: targetRoot,
    });
    armSyncTestFault('write-restore-completion');
    try {
      expect(() =>
        applyProjectBackupRestore({
          runtime: targetRuntime,
          bundleRoot,
          projectRoot: targetRoot,
          proposalId: proposal.proposalId,
        }),
      ).toThrow();
    } finally {
      clearSyncTestFaults();
    }
    const replay = applyProjectBackupRestore({
      runtime: targetRuntime,
      bundleRoot,
      projectRoot: targetRoot,
      proposalId: proposal.proposalId,
    });
    expect(replay.status).toBe('complete');
    expect(
      readSyncBase(targetRuntime.stateRoot, 'project', seeded.namespace.slice('project:'.length))
        ?.applied?.entries[`record:${seeded.namespace}:${seeded.memoryId}`]?.contentDigest,
    ).toBe(seeded.contentDigest);
  });

  test('a tombstoned identity conflicts on restore and is never created', () => {
    const { root } = syncFixture();
    const namespace = 'global';
    const memoryId = 'mem_0123456789abcdef0123456789abcdef';
    const pair = recordPairResources(namespace, memoryId);
    const metadata = JSON.parse(pair[0].content) as { contentDigest: string };
    const controls: DeletionControlsFile = {
      format: 'kyrbis-deletion-controls',
      schemaVersion: 2,
      kind: 'deletion-controls',
      controls: canonicalDeletionControls([
        {
          namespace,
          memoryId,
          typedIdentity: { type: 'finding', kind: 'distilled' },
          contentDigest: metadata.contentDigest,
          deletedAt: '2026-11-29T00:00:00.000Z',
        },
      ]),
      controlDigest: '',
    };
    controls.controlDigest = deletionControlDigest(controls);
    const bundleRoot = join(root, 'bundle');
    writeSyncBundle(
      bundleRoot,
      [...pair, { path: 'control/deletions.json', content: canonicalJsonFile(controls) }],
      { scope: 'global' },
    );
    const targetRuntime = harnessRuntime(join(root, 'restore-device'), {
      projectMemoryStore: join(root, 'restore-store'),
    });
    const proposal = planGlobalBackupRestore({ runtime: targetRuntime, bundleRoot });
    expect(proposal.conflicts.some((conflict) => conflict.reasonCode === 'deletion-conflict')).toBe(
      true,
    );
    expect(proposal.revivalDisclosure).toBeNull();
    expect(() =>
      applyGlobalBackupRestore({
        runtime: targetRuntime,
        bundleRoot,
        proposalId: proposal.proposalId,
      }),
    ).toThrow(/deletion-conflict/);
  });

  test('restore refuses a foreign project identity', () => {
    const { runtime, sourceRoot, targetRoot, root } = syncFixture();
    seedStorageFinding(runtime, sourceRoot);
    const bundleRoot = join(root, 'bundle');
    bundleFromStorage(runtime, sourceRoot, bundleRoot);
    initializeProjectStorage(runtime, targetRoot);
    const proposal = planProjectBackupRestore({ runtime, bundleRoot, projectRoot: targetRoot });
    expect(
      proposal.conflicts.some((conflict) => conflict.reasonCode === 'project-identity-conflict'),
    ).toBe(true);
    expect(() =>
      applyProjectBackupRestore({
        runtime,
        bundleRoot,
        projectRoot: targetRoot,
        proposalId: proposal.proposalId,
      }),
    ).toThrow(/project-identity-conflict/);
  });

  test('restore never overwrites a divergent local record', () => {
    const { runtime, targetRuntime, sourceRoot, targetRoot, root } = syncFixture();
    const seeded = seedStorageFinding(runtime, sourceRoot);
    const bundle1 = join(root, 'bundle1');
    bundleFromStorage(runtime, sourceRoot, bundle1);
    bindSyncTarget(targetRuntime, targetRoot, bundle1);
    const first = planProjectBackupRestore({
      runtime: targetRuntime,
      bundleRoot: bundle1,
      projectRoot: targetRoot,
    });
    applyProjectBackupRestore({
      runtime: targetRuntime,
      bundleRoot: bundle1,
      projectRoot: targetRoot,
      proposalId: first.proposalId,
    });
    updateStorageRecord(targetRuntime, targetRoot, seeded.memoryId, '# 结论\n\nTarget diverged.\n');
    updateStorageRecord(runtime, sourceRoot, seeded.memoryId, '# 结论\n\nSource diverged.\n');
    const bundle2 = join(root, 'bundle2');
    bundleFromStorage(runtime, sourceRoot, bundle2);
    const replan = planProjectBackupRestore({
      runtime: targetRuntime,
      bundleRoot: bundle2,
      projectRoot: targetRoot,
    });
    expect(replan.conflicts.some((conflict) => conflict.reasonCode === 'both-changed')).toBe(true);
    expect(() =>
      applyProjectBackupRestore({
        runtime: targetRuntime,
        bundleRoot: bundle2,
        projectRoot: targetRoot,
        proposalId: replan.proposalId,
      }),
    ).toThrow(/both-changed/);
  });
});
