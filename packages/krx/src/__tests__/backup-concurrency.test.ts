import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { exportProjectBackup } from '../lib/backup/bundle/backup-export.js';
import { applyProjectBackupSync, planProjectBackupSync } from '../lib/backup/sync/index.js';
import { withMemoryLock } from '../lib/filesystem/memory-lock.js';
import { centralProjectMemoryRoot } from '../lib/memory/project/central-store.js';
import { readProjectBinding } from '../lib/memory/project/project-registry-files.js';
import {
  bindSyncTarget,
  bundleFromStorage,
  seedStorageFinding,
  syncFixture,
} from './helpers/backup-sync.js';

describe('backup lock boundaries', () => {
  test('export fails closed while the memory root lock is held', () => {
    const { runtime, sourceRoot, root } = syncFixture();
    seedStorageFinding(runtime, sourceRoot);
    const memoryRoot = bundleRootMemory(runtime, sourceRoot);
    withMemoryLock(memoryRoot, () => {
      expect(() =>
        exportProjectBackup({ runtime, projectRoot: sourceRoot, output: join(root, 'bundle') }),
      ).toThrow(/another process/);
    });
  });

  test('sync apply fails closed while the target memory root lock is held', () => {
    const { runtime, targetRuntime, sourceRoot, targetRoot, root } = syncFixture();
    seedStorageFinding(runtime, sourceRoot);
    const bundleRoot = join(root, 'bundle');
    bundleFromStorage(runtime, sourceRoot, bundleRoot);
    const targetMemory = bindSyncTarget(targetRuntime, targetRoot, bundleRoot);
    const proposal = planProjectBackupSync({
      runtime: targetRuntime,
      bundleRoot,
      projectRoot: targetRoot,
    });
    withMemoryLock(targetMemory, () => {
      expect(() =>
        applyProjectBackupSync({
          runtime: targetRuntime,
          bundleRoot,
          projectRoot: targetRoot,
          proposalId: proposal.proposalId,
        }),
      ).toThrow(/another process/);
    });
    // After the lock releases, the same proposal applies cleanly.
    const result = applyProjectBackupSync({
      runtime: targetRuntime,
      bundleRoot,
      projectRoot: targetRoot,
      proposalId: proposal.proposalId,
    });
    expect(result.status).toBe('complete');
  });
});

function bundleRootMemory(
  runtime: ReturnType<typeof syncFixture>['runtime'],
  projectRoot: string,
): string {
  const binding = readProjectBinding(runtime.stateRoot, projectRoot);
  if (!binding) throw new Error('Expected binding');
  return centralProjectMemoryRoot(runtime, binding.projectId);
}
