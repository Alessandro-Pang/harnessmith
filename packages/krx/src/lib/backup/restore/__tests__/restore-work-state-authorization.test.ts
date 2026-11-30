import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { centralProjectFixture } from '../../../../__tests__/helpers/central-project-memory.js';
import { capturedIo, first, harnessRuntime } from '../../../../__tests__/helpers/harness.js';
import { initTask } from '../../../../commands/task/task.js';
import {
  centralProjectMemoryRoot,
  centralProjectTaskRoot,
  projectMemoryStoreRoot,
} from '../../../memory/project/central-store.js';
import {
  backupRegistryRoot,
  readProjectBinding,
} from '../../../memory/project/project-registry-files.js';
import { taskPath } from '../../../task/task-store.js';
import { exportProjectBackup, inspectProjectBackup } from '../../bundle/backup-export.js';
import { armSyncTestFault, clearSyncTestFaults } from '../../sync/sync-test-faults.js';
import { applyProjectBackupRestore, planProjectBackupRestore } from '../backup-restore.js';
import { transferTaskId } from '../task-transfer-brief.js';

/**
 * Re-review item 1: a pure Task transfer/handoff work-state bundle must pass
 * the read-only plan/proposal/conflict gate before any binding, central store
 * or Memory root initialization. A rejected proposal leaves zero side effects
 * on a fresh device; the authorized path and crash replay keep working.
 */
function workStateFixture() {
  const source = centralProjectFixture();
  initTask(
    source.centralRuntime,
    {
      project: source.projectRoot,
      id: 'source-task',
      objective: 'Objective for source-task',
      acceptance: ['Done'],
      nextAction: 'Continue the work',
    },
    capturedIo(),
  );
  const bundleRoot = join(source.root, 'bundle');
  exportProjectBackup({
    runtime: source.centralRuntime,
    projectRoot: source.projectRoot,
    output: bundleRoot,
  });
  const inspected = inspectProjectBackup(bundleRoot);
  expect(inspected.resources.some((resource) => resource.path.startsWith('records/'))).toBe(false);
  const targetRuntime = harnessRuntime(join(source.root, 'restore-device'), {
    projectMemoryStore: join(source.root, 'restore-store'),
  });
  const targetRoot = join(source.root, 'fresh-device');
  mkdirSync(targetRoot, { recursive: true });
  return { source, bundleRoot, inspected, targetRuntime, targetRoot };
}

describe('work-state restore initializes only after authorization', () => {
  test('a stale work-state proposal creates no binding, store, layout or journal', () => {
    const { bundleRoot, inspected, targetRuntime, targetRoot } = workStateFixture();
    const proposal = planProjectBackupRestore({
      runtime: targetRuntime,
      bundleRoot,
      projectRoot: targetRoot,
    });
    expect(proposal.kind).toBe('work-state');
    expect(() =>
      applyProjectBackupRestore({
        runtime: targetRuntime,
        bundleRoot,
        projectRoot: targetRoot,
        proposalId: `sha256:${'f'.repeat(64)}`,
        io: capturedIo(),
      }),
    ).toThrow(/stale|changed|no longer applicable/);
    const projectId = inspected.manifest.project?.projectId as string;
    expect(readProjectBinding(targetRuntime.stateRoot, targetRoot)).toBeUndefined();
    expect(existsSync(projectMemoryStoreRoot(targetRuntime))).toBe(false);
    expect(existsSync(centralProjectMemoryRoot(targetRuntime, projectId))).toBe(false);
    expect(existsSync(centralProjectTaskRoot(targetRuntime, projectId))).toBe(false);
    expect(existsSync(backupRegistryRoot(targetRuntime.stateRoot))).toBe(false);
  });

  test('a work-state conflict creates no binding, store or layout', () => {
    const { bundleRoot, inspected, targetRuntime, targetRoot } = workStateFixture();
    const projectId = inspected.manifest.project?.projectId as string;
    const briefResource = inspected.resources.find(
      (resource) => resource.path === 'transfer/source-task.json',
    );
    if (!briefResource) throw new Error('Expected the task transfer brief');
    const brief = JSON.parse(briefResource.content) as {
      sourceTaskId: string;
      objective: string;
    };
    const taskId = transferTaskId(
      inspected.manifest.bundleDigest,
      brief.sourceTaskId,
      brief.objective,
    );
    const taskRoot = centralProjectTaskRoot(targetRuntime, projectId);
    const targetPath = taskPath(targetRoot, taskId, taskRoot);
    // A divergent pre-existing ledger is a genuine task-target conflict.
    mkdirSync(dirname(targetPath), { recursive: true });
    const divergent = `${JSON.stringify({ projectRoot: join(targetRoot, 'foreign-checkout') })}\n`;
    writeFileSync(targetPath, divergent);
    const proposal = planProjectBackupRestore({
      runtime: targetRuntime,
      bundleRoot,
      projectRoot: targetRoot,
    });
    expect(
      proposal.conflicts.some((conflict) => conflict.reasonCode === 'task-target-conflict'),
    ).toBe(true);
    expect(() =>
      applyProjectBackupRestore({
        runtime: targetRuntime,
        bundleRoot,
        projectRoot: targetRoot,
        proposalId: proposal.proposalId,
        io: capturedIo(),
      }),
    ).toThrow(/Restore has conflicts: .*task-target-conflict/);
    expect(readProjectBinding(targetRuntime.stateRoot, targetRoot)).toBeUndefined();
    expect(existsSync(centralProjectMemoryRoot(targetRuntime, projectId))).toBe(false);
    expect(existsSync(join(taskRoot, 'README.md'))).toBe(false);
    expect(existsSync(backupRegistryRoot(targetRuntime.stateRoot))).toBe(false);
    expect(readFileSync(targetPath, 'utf8')).toBe(divergent);
  });

  test('the authorized work-state path still restores the Task and binding', () => {
    const { bundleRoot, inspected, targetRuntime, targetRoot } = workStateFixture();
    const proposal = planProjectBackupRestore({
      runtime: targetRuntime,
      bundleRoot,
      projectRoot: targetRoot,
    });
    const result = applyProjectBackupRestore({
      runtime: targetRuntime,
      bundleRoot,
      projectRoot: targetRoot,
      proposalId: proposal.proposalId,
      io: capturedIo(),
    });
    expect(result.status).toBe('complete');
    expect(result.taskIds.length).toBe(1);
    const binding = readProjectBinding(targetRuntime.stateRoot, targetRoot);
    expect(binding?.projectId).toBe(inspected.manifest.project?.projectId);
    if (!binding) throw new Error('Expected target project binding');
    const taskRoot = centralProjectTaskRoot(targetRuntime, binding.projectId);
    expect(existsSync(taskPath(targetRoot, first(result.taskIds), taskRoot))).toBe(true);
  });

  test('a crash before completion still replays to complete with the same proposal', () => {
    const { bundleRoot, targetRuntime, targetRoot } = workStateFixture();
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
          io: capturedIo(),
        }),
      ).toThrow(/finalization failed/);
    } finally {
      clearSyncTestFaults();
    }
    const replay = applyProjectBackupRestore({
      runtime: targetRuntime,
      bundleRoot,
      projectRoot: targetRoot,
      proposalId: proposal.proposalId,
      io: capturedIo(),
    });
    expect(replay.status).toBe('complete');
    expect(replay.alreadyPresentPaths.length).toBeGreaterThan(0);
  });
});
