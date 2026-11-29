import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { inspectProjectBackup } from '../lib/backup/bundle/backup-contract.js';
import { exportProjectBackup } from '../lib/backup/bundle/backup-export.js';
import { planProjectBackupSync } from '../lib/backup/sync/index.js';
import { projectNamespace } from '../lib/memory/storage/memory-identity.js';
import {
  initializeProjectStorage,
  withStorageTransaction,
} from '../lib/memory/storage/storage-transaction.js';
import { writeValidatedDocument } from '../lib/memory/storage/write-validated.js';
import {
  bindSyncTarget,
  recordPairResources,
  seedStorageFinding,
  syncFixture,
  writeSyncBundle,
} from './helpers/backup-sync.js';
import { assertMode } from './helpers/harness.js';
import { testDocument } from './helpers/memory-storage.js';

describe('backup secret and path safety', () => {
  test('the validated writer refuses secret bodies before they can be exported', () => {
    const { runtime, sourceRoot } = syncFixture();
    const initialized = initializeProjectStorage(runtime, sourceRoot);
    const namespace = projectNamespace(initialized.projectId);
    expect(() =>
      withStorageTransaction(runtime, sourceRoot, ({ root, db, now }) =>
        writeValidatedDocument(
          root,
          db,
          testDocument(namespace, { kind: 'distilled' }, '# 结论\n\nkey=AKIAIOSFODNN7EXAMPLE\n'),
          { now },
        ),
      ),
    ).toThrow(/secret/i);
  });

  test('inspect and sync plan reject a crafted bundle carrying secret material', () => {
    const { runtime, targetRuntime, sourceRoot, targetRoot, root } = syncFixture();
    const seeded = seedStorageFinding(runtime, sourceRoot);
    const pair = recordPairResources(seeded.namespace, seeded.memoryId);
    const bundleRoot = join(root, 'secret-bundle');
    writeSyncBundle(
      bundleRoot,
      [
        { ...pair[0], content: pair[0].content },
        { ...pair[1], content: pair[1].content.replace('Fixture', 'AKIAIOSFODNN7EXAMPLE') },
      ],
      { projectId: seeded.namespace.slice('project:'.length) },
    );
    expect(() => inspectProjectBackup(bundleRoot)).toThrow(/secret/i);
    bindSyncTarget(targetRuntime, targetRoot, bundleRoot);
    expect(() =>
      planProjectBackupSync({ runtime: targetRuntime, bundleRoot, projectRoot: targetRoot }),
    ).toThrow(/secret/i);
  });

  test('bundle files use portable private modes', () => {
    const { runtime, sourceRoot, root } = syncFixture();
    seedStorageFinding(runtime, sourceRoot);
    const bundleRoot = join(root, 'bundle');
    exportProjectBackup({ runtime, projectRoot: sourceRoot, output: bundleRoot });
    assertMode(bundleRoot, 0o700);
    assertMode(join(bundleRoot, 'manifest.json'), 0o600);
    assertMode(join(bundleRoot, 'resources'), 0o700);
  });

  test('inspect rejects traversal and absolute resource paths', () => {
    const { root } = syncFixture();
    const bundleRoot = join(root, 'traversal');
    writeSyncBundle(bundleRoot, [
      { path: '../escape.md', content: 'x', role: 'sensitive-history' },
    ]);
    expect(() => inspectProjectBackup(bundleRoot)).toThrow();
  });
});
