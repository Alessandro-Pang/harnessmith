import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { canonicalPath } from '@harnessmith/shared/filesystem/path';
import { afterEach, expect, test } from 'vitest';
import { checkpointTask, initTask } from '../commands/task/task.js';
import { exportProjectBackup } from '../lib/backup/bundle/backup-export.js';
import {
  applyProjectBackupRestore,
  planProjectBackupRestore,
} from '../lib/backup/restore/backup-restore.js';
import { resolveMemoryRoot } from '../lib/memory/core/memory-path.js';
import { bindingPath, readProjectBinding } from '../lib/memory/project/project-registry-files.js';
import { initializeProjectMemory } from '../lib/project/project-memory.js';
import { readTask } from '../lib/task/task-store.js';
import { capturedIo, harnessRuntime } from './helpers/harness.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function durableDocument(): string {
  return `---
title: Central restore finding
description: A durable decision restored into the central context root
type: distilled-memory
memory-kind: distilled
status: active
owners: [test-owner]
created: '2026-11-01'
updated: '2026-11-01'
project: source-project
tags: [example]
scope: []
source-refs: []
source-of-truth: false
schema-version: 1
---

# Central restore finding

A durable decision that must survive restore into the central root.
`;
}

function centralRestoreFixture({ prebound = false }: { prebound?: boolean } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'harnessmith-backup-restore-central-'));
  roots.push(root);
  const runtime = harnessRuntime(root);
  const sourceRoot = join(root, 'source-project');
  mkdirSync(sourceRoot, { recursive: true });
  initializeProjectMemory(runtime, sourceRoot);
  const sourceMemoryRoot = resolveMemoryRoot(runtime, sourceRoot);
  mkdirSync(join(sourceMemoryRoot, 'distilled'), { recursive: true });
  writeFileSync(join(sourceMemoryRoot, 'distilled', 'example.md'), durableDocument());
  initTask(
    runtime,
    {
      project: sourceRoot,
      id: 'source-task',
      objective: 'Restore into a central context root',
      acceptance: ['Restore durable memory'],
      nextAction: 'Verify the restored workspace',
    },
    capturedIo(),
  );
  checkpointTask(
    {
      project: sourceRoot,
      id: 'source-task',
      summary: 'Exported the durable documents',
      nextAction: 'Verify the restored workspace',
    },
    capturedIo(),
    runtime,
  );
  const bundleRoot = join(root, 'bundle');
  exportProjectBackup({ runtime, projectRoot: sourceRoot, output: bundleRoot });
  const sourceBinding = readProjectBinding(runtime.stateRoot, sourceRoot);
  if (!sourceBinding) throw new Error('Expected a source backup binding');

  const targetRoot = join(root, 'target-project');
  mkdirSync(targetRoot, { recursive: true });
  const targetStoreRoot = join(root, 'target-central-store');
  const targetRuntime = harnessRuntime(root, { projectMemoryStore: targetStoreRoot });
  const memoryRoot = join(targetStoreRoot, 'projects', sourceBinding.projectId, 'agent-docs');
  if (prebound) {
    // A structurally current binding whose central store is unavailable.
    writeFileSync(
      bindingPath(runtime.stateRoot, targetRoot),
      `${JSON.stringify(
        {
          schemaVersion: 2,
          storeId: sourceBinding.storeId,
          projectId: sourceBinding.projectId,
          workspaceId: `ws_${randomUUID()}`,
          projectRoot: canonicalPath(targetRoot),
          createdAt: new Date().toISOString(),
        },
        null,
        2,
      )}\n`,
    );
  }
  return {
    root,
    runtime,
    targetRuntime,
    sourceRoot,
    targetRoot,
    bundleRoot,
    memoryRoot,
    sourceBinding,
  };
}

test('restore initializes a fresh target with the bundle identity and stays central', () => {
  const { targetRuntime, targetRoot, bundleRoot, memoryRoot, sourceBinding } =
    centralRestoreFixture();
  const proposal = planProjectBackupRestore({
    runtime: targetRuntime,
    bundleRoot,
    projectRoot: targetRoot,
  });
  expect(proposal.conflicts).toEqual([]);
  expect(proposal.targetMemoryRoot).toBe(memoryRoot);
  const transfer = proposal.resources.find((resource) => resource.role === 'transfer-brief');
  if (!transfer) throw new Error('Expected a transfer resource');
  expect(transfer.targetPath.startsWith(join(memoryRoot, 'working'))).toBe(true);

  const result = applyProjectBackupRestore({
    runtime: targetRuntime,
    bundleRoot,
    projectRoot: targetRoot,
    proposalId: proposal.proposalId,
  });
  // The fresh target must reuse the bundle identity, never a random projectId.
  expect(result.projectId).toBe(sourceBinding.projectId);
  expect(readProjectBinding(targetRuntime.stateRoot, targetRoot)?.projectId).toBe(
    sourceBinding.projectId,
  );
  expect(result.taskIds).toHaveLength(1);
  const [taskId] = result.taskIds;
  if (!taskId) throw new Error('Expected a transferred task ID');
  expect(existsSync(join(memoryRoot, 'working', taskId, 'task.json'))).toBe(true);
  expect(existsSync(join(memoryRoot, 'working', taskId, 'progress.md'))).toBe(true);
  const core = readFileSync(join(memoryRoot, 'core.md'), 'utf8');
  expect(core).toContain(`memory:working/${taskId}/progress`);
  expect(core).toContain('memory:distilled/example');
  expect(existsSync(join(memoryRoot, 'distilled', 'example.md'))).toBe(true);
  expect(existsSync(join(targetRoot, '.agent-docs'))).toBe(false);

  const restored = readTask(targetRoot, taskId, memoryRoot).value;
  expect(restored.projectRoot).toBe(targetRoot);
  expect(restored.acceptance.every((criterion) => criterion.status === 'pending')).toBe(true);
  expect(restored.acceptance.every((criterion) => criterion.evidence.length === 0)).toBe(true);
  expect(restored.checkpoints).toEqual([]);

  const repeated = applyProjectBackupRestore({
    runtime: targetRuntime,
    bundleRoot,
    projectRoot: targetRoot,
    proposalId: proposal.proposalId,
  });
  expect(repeated.taskIds).toEqual(result.taskIds);
  expect(repeated.importedPaths).toEqual([]);
  expect(existsSync(join(targetRoot, '.agent-docs'))).toBe(false);
});

test('restore fails closed when the bound central store is unavailable', () => {
  const { targetRuntime, targetRoot, bundleRoot } = centralRestoreFixture({ prebound: true });
  expect(() =>
    planProjectBackupRestore({
      runtime: targetRuntime,
      bundleRoot,
      projectRoot: targetRoot,
    }),
  ).toThrow(/conflict/i);
  expect(() =>
    applyProjectBackupRestore({
      runtime: targetRuntime,
      bundleRoot,
      projectRoot: targetRoot,
      proposalId: 'sha256:unused',
    }),
  ).toThrow(/conflict/i);
  expect(existsSync(join(targetRoot, '.agent-docs'))).toBe(false);
});

test('restore rejects a target bound to a different project identity', () => {
  const { targetRuntime, targetRoot, bundleRoot } = centralRestoreFixture();
  initializeProjectMemory(targetRuntime, targetRoot);
  const proposal = planProjectBackupRestore({
    runtime: targetRuntime,
    bundleRoot,
    projectRoot: targetRoot,
  });
  expect(proposal.conflicts.map((conflict) => conflict.reasonCode)).toContain(
    'project-identity-conflict',
  );
  expect(() =>
    applyProjectBackupRestore({
      runtime: targetRuntime,
      bundleRoot,
      projectRoot: targetRoot,
      proposalId: proposal.proposalId,
    }),
  ).toThrow(/project-identity-conflict/i);
});
