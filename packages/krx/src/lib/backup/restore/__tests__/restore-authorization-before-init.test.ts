import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import {
  bundleFromStorage,
  seedStorageFinding,
  syncFixture,
} from '../../../../__tests__/helpers/backup-sync.js';
import { harnessRuntime } from '../../../../__tests__/helpers/harness.js';
import {
  globalStorageFixture,
  testDocument,
} from '../../../../__tests__/helpers/memory-storage.js';
import {
  centralProjectMemoryRoot,
  projectMemoryStoreRoot,
} from '../../../memory/project/central-store.js';
import { readProjectBinding } from '../../../memory/project/project-registry-files.js';
import { withStorageTransaction } from '../../../memory/storage/storage-transaction.js';
import { writeValidatedDocument } from '../../../memory/storage/write/write-validated.js';
import { exportGlobalBackup } from '../../bundle/backup-export.js';
import { applyGlobalBackupRestore, applyProjectBackupRestore } from '../backup-restore.js';

/**
 * WP7 review item 9: restore must run the read-only plan/proposal/conflict
 * gate before any binding/store/layout initialization. A rejected proposal
 * leaves zero side effects on a fresh device.
 */
describe('restore initializes only after authorization', () => {
  test('a stale project proposal creates no binding, store or layout', () => {
    const { runtime, sourceRoot, root } = syncFixture();
    seedStorageFinding(runtime, sourceRoot);
    const bundleRoot = join(root, 'bundle');
    bundleFromStorage(runtime, sourceRoot, bundleRoot);
    const targetRoot = join(root, 'fresh-device');
    mkdirSync(targetRoot, { recursive: true });
    const targetRuntime = harnessRuntime(join(root, 'restore-device'), {
      projectMemoryStore: join(root, 'restore-store'),
    });
    expect(() =>
      applyProjectBackupRestore({
        runtime: targetRuntime,
        bundleRoot,
        projectRoot: targetRoot,
        proposalId: `sha256:${'f'.repeat(64)}`,
      }),
    ).toThrow(/stale|changed|no longer applicable/);
    expect(readProjectBinding(targetRuntime.stateRoot, targetRoot)).toBeUndefined();
    expect(existsSync(projectMemoryStoreRoot(targetRuntime))).toBe(false);
    const manifestProjectId = (
      JSON.parse(readFileSync(join(bundleRoot, 'manifest.json'), 'utf8')) as {
        project: { projectId: string };
      }
    ).project.projectId;
    expect(existsSync(centralProjectMemoryRoot(targetRuntime, manifestProjectId))).toBe(false);
  });

  test('a stale global proposal creates no storage layout', () => {
    const { runtime: source, root } = globalStorageFixture();
    withStorageTransaction(source, 'global', ({ root, db, now }) => {
      const outcome = writeValidatedDocument(
        root,
        db,
        { ...testDocument('global', { retention: 'durable' }), writer: 'global-personal' },
        { now },
      );
      if (outcome.status !== 'committed') throw new Error('Global seed failed');
    });
    const bundleRoot = join(root, 'global-bundle');
    exportGlobalBackup({
      runtime: source,
      output: bundleRoot,
      profile: 'full',
      includeSensitive: true,
    });
    const targetRuntime = harnessRuntime(join(root, 'restore-device'));
    expect(existsSync(targetRuntime.memoryHome)).toBe(false);
    expect(() =>
      applyGlobalBackupRestore({
        runtime: targetRuntime,
        bundleRoot,
        proposalId: `sha256:${'f'.repeat(64)}`,
      }),
    ).toThrow(/stale|changed|no longer applicable/);
    expect(existsSync(targetRuntime.memoryHome)).toBe(false);
  });
});
