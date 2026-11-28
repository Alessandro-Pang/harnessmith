import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sha256Prefixed as sha256Text } from '@harnessmith/shared/text/sha256';
import { afterEach, describe, expect, test } from 'vitest';
import { runCli } from '../cli.js';
import { checkpointTask, initTask } from '../commands/task/task.js';
import {
  backupBundleDigest,
  backupSourceDigest,
  type ProjectBackupManifest,
} from '../lib/backup/bundle/backup-contract.js';
import { exportProjectBackup } from '../lib/backup/bundle/backup-export.js';
import {
  applyProjectBackupRestore,
  planProjectBackupRestore,
} from '../lib/backup/restore/backup-restore.js';
import { updateFrontmatter } from '../lib/contract/frontmatter.js';
import { calendarDate } from '../lib/filesystem/calendar-date.js';
import { removeCoreReference } from '../lib/memory/core/memory-core.js';
import { resolveMemoryRoot } from '../lib/memory/core/memory-path.js';
import { validateMemoryPreflight } from '../lib/memory/core/memory-preflight.js';
import { readProjectBinding } from '../lib/memory/project/project-binding.js';
import { initializeProjectMemory } from '../lib/project/project-memory.js';
import { readTask, taskDirectory, taskPath } from '../lib/task/task-store.js';
import { workflowRelationsForProject } from '../lib/workflow/workflow-relations.js';
import { capturedIo, harnessRuntime } from './helpers/harness.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'harnessmith-backup-restore-'));
  roots.push(root);
  const runtime = harnessRuntime(root);
  const projectRoot = join(root, 'source-project');
  mkdirSync(projectRoot, { recursive: true });
  return { root, runtime, projectRoot };
}

function memoryDocument(title: string, status: 'active' | 'archived' = 'active'): string {
  return `---
title: ${title}
description: ${title} documents a durable restore decision
type: distilled-memory
memory-kind: distilled
status: ${status}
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

# ${title}

A durable decision that must survive restore.
`;
}

function seedProject(projectRoot: string, runtime: ReturnType<typeof harnessRuntime>): void {
  initTask(runtime, {
    project: projectRoot,
    id: 'source-task',
    objective: 'Restore project memory safely',
    acceptance: ['Restore durable memory'],
    nextAction: 'Verify the restored workspace',
  });
  const memoryRoot = resolveMemoryRoot(runtime, projectRoot);
  mkdirSync(join(memoryRoot, 'distilled'), { recursive: true });
  writeFileSync(join(memoryRoot, 'distilled', 'example.md'), memoryDocument('Example finding'));
  mkdirSync(join(memoryRoot, '_archive', '2026', '11', 'distilled'), { recursive: true });
  writeFileSync(
    join(memoryRoot, '_archive', '2026', '11', 'distilled', 'old.md'),
    memoryDocument('Archived finding', 'archived'),
  );
  checkpointTask(
    {
      project: projectRoot,
      id: 'source-task',
      summary: 'Exported the durable documents',
      nextAction: 'Verify the restored workspace',
    },
    capturedIo(),
    runtime,
  );
  checkpointTask(
    {
      project: projectRoot,
      id: 'source-task',
      summary: 'Kept a checkpoint without a next action',
    },
    capturedIo(),
    runtime,
  );
}

function privateInput(projectRoot: string, runtime: ReturnType<typeof harnessRuntime>): void {
  runCli(
    [
      'memory',
      'capture-input',
      projectRoot,
      '--title',
      'Private project input',
      '--content',
      'Sensitive original history is restored only as an archive.',
      '--source',
      'chat',
      '--mode',
      'verbatim',
      '--purpose',
      'explicit-retain',
      '--retention',
      'durable',
      '--json',
    ],
    { runtime, io: capturedIo() },
  );
}

describe('project backup restore', () => {
  test('restores durable documents, archives, core references, and a fresh task idempotently', () => {
    const { root, runtime, projectRoot } = fixture();
    seedProject(projectRoot, runtime);
    const bundleRoot = join(root, 'bundle');
    exportProjectBackup({ runtime, projectRoot, output: bundleRoot });
    const targetRoot = join(root, 'target-project');
    mkdirSync(targetRoot, { recursive: true });

    const targetRuntime = harnessRuntime(join(root, 'target-home'));
    const proposal = planProjectBackupRestore({
      runtime: targetRuntime,
      bundleRoot,
      projectRoot: targetRoot,
    });
    expect(proposal.proposalId).toMatch(/^sha256:[a-f0-9]{64}$/);
    expect(proposal.conflicts).toEqual([]);
    expect(readProjectBinding(targetRuntime.stateRoot, targetRoot)).toBeUndefined();

    const result = applyProjectBackupRestore({
      runtime: targetRuntime,
      bundleRoot,
      projectRoot: targetRoot,
      proposalId: proposal.proposalId,
    });
    const targetMemoryRoot = resolveMemoryRoot(targetRuntime, targetRoot);
    expect(result.taskIds).toHaveLength(1);
    const [taskId] = result.taskIds;
    if (!taskId) throw new Error('Expected a transferred task ID');
    expect(taskId).not.toBe('source-task');
    const restored = readTask(targetRoot, taskId, targetMemoryRoot).value;
    expect(restored.projectRoot).toBe(targetRoot);
    expect(restored.nextAction).toBe('Verify the restored workspace');
    expect(restored.acceptance.every((criterion) => criterion.status === 'pending')).toBe(true);
    expect(restored.acceptance.every((criterion) => criterion.evidence.length === 0)).toBe(true);
    expect(restored.checkpoints).toEqual([]);
    expect(readFileSync(join(targetMemoryRoot, 'distilled', 'example.md'), 'utf8')).toContain(
      'Example finding',
    );
    expect(readFileSync(join(targetMemoryRoot, 'core.md'), 'utf8')).toContain(
      'memory:distilled/example',
    );
    expect(
      existsSync(join(targetMemoryRoot, '_archive', '2026', '11', 'distilled', 'old.md')),
    ).toBe(true);
    expect(readProjectBinding(targetRuntime.stateRoot, targetRoot)?.projectId).toBe(
      readProjectBinding(runtime.stateRoot, projectRoot)?.projectId,
    );
    expect(readProjectBinding(targetRuntime.stateRoot, targetRoot)?.workspaceId).not.toBe(
      readProjectBinding(runtime.stateRoot, projectRoot)?.workspaceId,
    );
    expect(workflowRelationsForProject(targetRoot, targetMemoryRoot).conflicts).toEqual([]);
    expect(() => validateMemoryPreflight(targetMemoryRoot, 'project')).not.toThrow();
    expect(existsSync(join(targetRoot, '.agent-docs'))).toBe(false);

    const repeated = applyProjectBackupRestore({
      runtime: targetRuntime,
      bundleRoot,
      projectRoot: targetRoot,
      proposalId: proposal.proposalId,
    });
    expect(repeated.taskIds).toEqual(result.taskIds);
    const taskFiles = readdirSync(join(targetMemoryRoot, 'working'), { recursive: true })
      .map(String)
      .filter((path) => path.endsWith('task.json'));
    expect(taskFiles).toHaveLength(1);
    expect(() =>
      applyProjectBackupRestore({
        runtime: targetRuntime,
        bundleRoot,
        projectRoot: targetRoot,
        proposalId: 'sha256:0000000000000000000000000000000000000000000000000000000000000000',
      }),
    ).toThrow(/stale|changed|proposal/i);
  });

  test('rejects a self-consistent transfer brief that carries environment identity', () => {
    const { root, runtime, projectRoot } = fixture();
    seedProject(projectRoot, runtime);
    const bundleRoot = join(root, 'bundle');
    exportProjectBackup({ runtime, projectRoot, output: bundleRoot });
    const transferPath = join(bundleRoot, 'resources', 'transfer', 'source-task.json');
    const brief = JSON.parse(readFileSync(transferPath, 'utf8')) as Record<string, unknown>;
    brief.projectRoot = '/another-machine/source';
    brief.evidence = [{ verificationPassed: true }];
    writeFileSync(transferPath, JSON.stringify(brief));
    const manifestPath = join(bundleRoot, 'manifest.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as ProjectBackupManifest;
    const resource = manifest.resources.find((entry) => entry.path === 'transfer/source-task.json');
    if (!resource) throw new Error('Expected transfer resource');
    resource.bytes = Buffer.byteLength(JSON.stringify(brief));
    resource.sha256 = sha256Text(JSON.stringify(brief));
    manifest.sourceDigest = backupSourceDigest(manifest.resources);
    manifest.bundleDigest = backupBundleDigest(manifest);
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

    const targetRoot = join(root, 'target-project');
    mkdirSync(targetRoot, { recursive: true });
    expect(() =>
      planProjectBackupRestore({ runtime, bundleRoot, projectRoot: targetRoot }),
    ).toThrow(/task transfer brief/i);
  });

  test('rejects a malformed proposal ID before applying a restore', () => {
    const { root, runtime, projectRoot } = fixture();
    seedProject(projectRoot, runtime);
    const bundleRoot = join(root, 'bundle');
    exportProjectBackup({ runtime, projectRoot, output: bundleRoot });
    const targetRoot = join(root, 'target-project');
    mkdirSync(targetRoot, { recursive: true });
    expect(() =>
      applyProjectBackupRestore({
        runtime,
        bundleRoot,
        projectRoot: targetRoot,
        proposalId: 'not-a-digest',
      }),
    ).toThrow(/invalid restore proposal id/i);
  });

  test('rejects bundle changes and target conflicts without overwriting content', () => {
    const { root, runtime, projectRoot } = fixture();
    seedProject(projectRoot, runtime);
    const bundleRoot = join(root, 'bundle');
    exportProjectBackup({ runtime, projectRoot, output: bundleRoot });
    const targetRoot = join(root, 'target-project');
    mkdirSync(targetRoot, { recursive: true });
    const proposal = planProjectBackupRestore({ runtime, bundleRoot, projectRoot: targetRoot });

    const sourceBinding = readProjectBinding(runtime.stateRoot, projectRoot);
    if (!sourceBinding) throw new Error('Expected a source binding');
    initializeProjectMemory(runtime, targetRoot, { projectId: sourceBinding.projectId });
    const targetMemoryRoot = resolveMemoryRoot(runtime, targetRoot);
    const target = join(targetMemoryRoot, 'distilled', 'example.md');
    mkdirSync(join(targetMemoryRoot, 'distilled'), { recursive: true });
    writeFileSync(target, memoryDocument('Locally owned finding'));
    expect(() =>
      applyProjectBackupRestore({
        runtime,
        bundleRoot,
        projectRoot: targetRoot,
        proposalId: proposal.proposalId,
      }),
    ).toThrow(/conflict|proposal|state/i);
    expect(readFileSync(target, 'utf8')).toBe(memoryDocument('Locally owned finding'));

    const conflictProposal = planProjectBackupRestore({
      runtime,
      bundleRoot,
      projectRoot: targetRoot,
    });
    expect(() =>
      applyProjectBackupRestore({
        runtime,
        bundleRoot,
        projectRoot: targetRoot,
        proposalId: conflictProposal.proposalId,
      }),
    ).toThrow(/Restore has conflicts/);
    expect(readFileSync(target, 'utf8')).toBe(memoryDocument('Locally owned finding'));

    writeFileSync(join(bundleRoot, 'manifest.json'), '{}');
    expect(() =>
      applyProjectBackupRestore({
        runtime,
        bundleRoot,
        projectRoot: targetRoot,
        proposalId: proposal.proposalId,
      }),
    ).toThrow(/manifest|schema|digest/i);
    expect(readFileSync(target, 'utf8')).toBe(memoryDocument('Locally owned finding'));
  });

  test('restores explicitly selected sensitive history only as archived documents', () => {
    const { root, runtime, projectRoot } = fixture();
    seedProject(projectRoot, runtime);
    privateInput(projectRoot, runtime);
    writeFileSync(
      join(resolveMemoryRoot(runtime, projectRoot), 'inputs', 'plain.md'),
      memoryDocument('Undated private input'),
    );
    const bundleRoot = join(root, 'bundle');
    exportProjectBackup({
      runtime,
      projectRoot,
      output: bundleRoot,
      profile: 'full',
      includeSensitive: true,
    });
    const targetRoot = join(root, 'target-project');
    mkdirSync(targetRoot, { recursive: true });
    const targetRuntime = harnessRuntime(join(root, 'target-home'));
    const proposal = planProjectBackupRestore({
      runtime: targetRuntime,
      bundleRoot,
      projectRoot: targetRoot,
    });
    applyProjectBackupRestore({
      runtime: targetRuntime,
      bundleRoot,
      projectRoot: targetRoot,
      proposalId: proposal.proposalId,
    });

    const targetMemoryRoot = resolveMemoryRoot(targetRuntime, targetRoot);
    expect(existsSync(join(targetMemoryRoot, 'inputs'))).toBe(false);
    const archiveRoot = join(targetMemoryRoot, '_archive');
    const archivedFiles = readdirSync(archiveRoot, { recursive: true }).map(String);
    expect(archivedFiles.some((path) => path.endsWith('.md') && path.includes('inputs'))).toBe(
      true,
    );
    const [archivedInput] = archivedFiles
      .filter((path) => path.endsWith('.md') && path.includes('inputs'))
      .map((path) => join(archiveRoot, path));
    if (!archivedInput) throw new Error('Expected archived sensitive input');
    expect(readFileSync(archivedInput, 'utf8')).toContain('status: archived');
    expect(() => validateMemoryPreflight(targetMemoryRoot, 'project')).not.toThrow();
  });

  test('restores closed tasks only as history and never as an active passed task', () => {
    const { root, runtime, projectRoot } = fixture();
    seedProject(projectRoot, runtime);
    const sourceMemoryRoot = resolveMemoryRoot(runtime, projectRoot);
    const completed = readTask(projectRoot, 'source-task', sourceMemoryRoot).value;
    completed.status = 'complete';
    for (const criterion of completed.acceptance) criterion.status = 'passed';
    writeFileSync(
      taskPath(projectRoot, 'source-task', sourceMemoryRoot),
      `${JSON.stringify(completed, null, 2)}\n`,
    );
    const progressPath = join(
      taskDirectory(projectRoot, 'source-task', sourceMemoryRoot),
      'progress.md',
    );
    writeFileSync(
      progressPath,
      updateFrontmatter(readFileSync(progressPath, 'utf8'), { status: 'complete' }),
    );
    const corePath = join(sourceMemoryRoot, 'core.md');
    writeFileSync(
      corePath,
      removeCoreReference(
        readFileSync(corePath, 'utf8'),
        'Active Work',
        'memory:working/source-task/progress',
        calendarDate(runtime),
      ),
    );
    const bundleRoot = join(root, 'bundle');
    const manifest = exportProjectBackup({ runtime, projectRoot, output: bundleRoot });
    expect(manifest.resources.some((resource) => resource.role === 'transfer-brief')).toBe(false);
    expect(manifest.resources.some((resource) => resource.path.includes('closed-tasks'))).toBe(
      true,
    );

    const targetRoot = join(root, 'target-project');
    mkdirSync(targetRoot, { recursive: true });
    const targetRuntime = harnessRuntime(join(root, 'target-home'));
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
    });
    const targetMemoryRoot = resolveMemoryRoot(targetRuntime, targetRoot);
    expect(result.taskIds).toEqual([]);
    expect(existsSync(join(targetMemoryRoot, 'working', 'source-task', 'task.json'))).toBe(false);
    const historyPath = join(
      targetMemoryRoot,
      '_archive',
      '2026',
      '11',
      'closed-tasks',
      'source-task.json',
    );
    const history = readFileSync(historyPath, 'utf8');
    expect(history).toContain('complete');
    expect(history).not.toContain('projectRoot');
    expect(history).not.toContain('evidence');
  });
});
