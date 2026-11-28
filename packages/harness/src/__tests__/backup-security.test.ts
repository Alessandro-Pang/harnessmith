import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { runCli } from '../cli.js';
import { initTask } from '../commands/task/task.js';
import { exportProjectBackup, inspectProjectBackup } from '../lib/backup/bundle/backup-export.js';
import {
  applyProjectBackupRestore,
  planProjectBackupRestore,
} from '../lib/backup/restore/backup-restore.js';
import { transferTaskId } from '../lib/backup/restore/task-restore.js';
import { resolveMemoryRoot } from '../lib/memory/core/memory-path.js';
import { ensureProjectBinding } from '../lib/memory/project/project-binding.js';
import { findIdentityByAliases } from '../lib/memory/project/project-registry-files.js';
import { initializeProjectMemory } from '../lib/project/project-memory.js';
import { readTask, taskPath, writeTask } from '../lib/task/task-store.js';
import { capturedIo, harnessRuntime } from './helpers/harness.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'harnessmith-backup-security-'));
  roots.push(root);
  const runtime = harnessRuntime(root);
  const projectRoot = join(root, 'source');
  mkdirSync(projectRoot, { recursive: true });
  return { root, runtime, projectRoot };
}

function durableDocument(title = 'Example finding'): string {
  return `---
title: ${title}
description: ${title} verifies backup integrity
type: distilled-memory
memory-kind: distilled
status: active
owners: [test-owner]
created: '2026-11-01'
updated: '2026-11-01'
project: source
tags: [example]
scope: []
source-refs: []
source-of-truth: false
schema-version: 1
---

# ${title}

Durable backup content with replacement character: \uFFFD
`;
}

function seedDurable(projectRoot: string, runtime: ReturnType<typeof harnessRuntime>): void {
  initializeProjectMemory(runtime, projectRoot);
  const memoryRoot = resolveMemoryRoot(runtime, projectRoot);
  mkdirSync(join(memoryRoot, 'distilled'), { recursive: true });
  writeFileSync(join(memoryRoot, 'distilled', 'example.md'), durableDocument());
}

function privateInput(projectRoot: string, runtime: ReturnType<typeof harnessRuntime>): void {
  runCli(
    [
      'memory',
      'capture-input',
      projectRoot,
      '--title',
      'Private historical input',
      '--content',
      'Sensitive historical text must require consent on every export.',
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

describe('backup security and isolation', () => {
  test('rejects a pre-existing completed Task instead of accepting it as a transfer', () => {
    const { root, runtime, projectRoot } = fixture();
    initTask(runtime, {
      project: projectRoot,
      id: 'source-task',
      objective: 'Restore project memory safely',
      acceptance: ['Restore durable memory'],
      nextAction: 'Verify the restored workspace',
    });
    const bundleRoot = join(root, 'bundle');
    const manifest = exportProjectBackup({ runtime, projectRoot, output: bundleRoot });
    const targetRoot = join(root, 'target');
    mkdirSync(targetRoot, { recursive: true });
    const taskId = transferTaskId(
      manifest.bundleDigest,
      'source-task',
      'Restore project memory safely',
    );
    initializeProjectMemory(runtime, targetRoot, {
      projectId: manifest.project.projectId,
      identityHint: manifest.project,
    });
    const targetMemoryRoot = resolveMemoryRoot(runtime, targetRoot);
    const existing = initTask(runtime, {
      project: targetRoot,
      id: taskId,
      objective: 'Restore project memory safely',
      acceptance: ['Restore durable memory'],
      nextAction: 'Verify the restored workspace',
    });
    existing.status = 'complete';
    for (const criterion of existing.acceptance) criterion.status = 'passed';
    writeTask(
      taskPath(targetRoot, taskId, targetMemoryRoot),
      existing,
      capturedIo(),
      targetMemoryRoot,
    );
    const proposal = planProjectBackupRestore({ runtime, bundleRoot, projectRoot: targetRoot });

    expect(() =>
      applyProjectBackupRestore({
        runtime,
        bundleRoot,
        projectRoot: targetRoot,
        proposalId: proposal.proposalId,
      }),
    ).toThrow(/conflict/i);
    expect(readTask(targetRoot, taskId, targetMemoryRoot).value.status).toBe('complete');
  });

  test('rejects replay after the transferred Task status or evidence has changed', () => {
    const { root, runtime, projectRoot } = fixture();
    initTask(runtime, {
      project: projectRoot,
      id: 'source-task',
      objective: 'Restore project memory safely',
      acceptance: ['Restore durable memory'],
      nextAction: 'Verify the restored workspace',
    });
    const bundleRoot = join(root, 'bundle');
    exportProjectBackup({ runtime, projectRoot, output: bundleRoot });
    const targetRoot = join(root, 'target');
    mkdirSync(targetRoot, { recursive: true });
    const proposal = planProjectBackupRestore({ runtime, bundleRoot, projectRoot: targetRoot });
    const result = applyProjectBackupRestore({
      runtime,
      bundleRoot,
      projectRoot: targetRoot,
      proposalId: proposal.proposalId,
    });
    const taskId = result.taskIds[0];
    if (!taskId) throw new Error('Expected transferred Task');
    const targetMemoryRoot = resolveMemoryRoot(runtime, targetRoot);
    const changed = readTask(targetRoot, taskId, targetMemoryRoot).value;
    changed.status = 'complete';
    for (const criterion of changed.acceptance) criterion.status = 'passed';
    writeTask(
      taskPath(targetRoot, taskId, targetMemoryRoot),
      changed,
      capturedIo(),
      targetMemoryRoot,
    );

    expect(() =>
      applyProjectBackupRestore({
        runtime,
        bundleRoot,
        projectRoot: targetRoot,
        proposalId: proposal.proposalId,
      }),
    ).toThrow(/conflict|stale|changed/i);
  });

  test('does not leak archived sensitive imports on the next default export', () => {
    const { root, runtime, projectRoot } = fixture();
    seedDurable(projectRoot, runtime);
    privateInput(projectRoot, runtime);
    const bundleRoot = join(root, 'full-bundle');
    exportProjectBackup({
      runtime,
      projectRoot,
      output: bundleRoot,
      profile: 'full',
      includeSensitive: true,
    });
    const targetRoot = join(root, 'target');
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

    const defaultBundle = join(root, 'default-bundle');
    const manifest = exportProjectBackup({
      runtime: targetRuntime,
      projectRoot: targetRoot,
      output: defaultBundle,
    });
    expect(manifest.resources.every((resource) => !resource.path.includes('/imports/'))).toBe(true);
    expect(manifest.contentClasses).not.toContain('sensitive-history');
    expect(manifest.resources.map((resource) => resource.path)).not.toContain(
      '_archive/2026/11/imports/inputs/private.md',
    );
    expect(() => inspectProjectBackup(defaultBundle)).not.toThrow();

    const fullAgain = join(root, 'full-again-bundle');
    const fullManifest = exportProjectBackup({
      runtime: targetRuntime,
      projectRoot: targetRoot,
      output: fullAgain,
      profile: 'full',
      includeSensitive: true,
    });
    expect(fullManifest.contentClasses).toContain('sensitive-history');
    expect(() => inspectProjectBackup(fullAgain)).not.toThrow();
    const secondTarget = join(root, 'second-target');
    mkdirSync(secondTarget, { recursive: true });
    const secondRuntime = harnessRuntime(join(root, 'second-target-home'));
    const secondProposal = planProjectBackupRestore({
      runtime: secondRuntime,
      bundleRoot: fullAgain,
      projectRoot: secondTarget,
    });
    applyProjectBackupRestore({
      runtime: secondRuntime,
      bundleRoot: fullAgain,
      projectRoot: secondTarget,
      proposalId: secondProposal.proposalId,
    });
    const archived = (project: string, projectRuntime: ReturnType<typeof harnessRuntime>) =>
      readdirSync(join(resolveMemoryRoot(projectRuntime, project), '_archive'), { recursive: true })
        .map(String)
        .filter((path) => path.includes('/imports/'))
        .sort();
    expect(archived(secondTarget, secondRuntime)).toEqual(archived(targetRoot, targetRuntime));
    expect(
      archived(secondTarget, secondRuntime).every((path) => !path.includes('/imports/_archive/')),
    ).toBe(true);
  });

  test('rejects unlisted resource links, directory links, and hardlinked manifests', () => {
    if (process.platform === 'win32') return;
    const { root, runtime, projectRoot } = fixture();
    seedDurable(projectRoot, runtime);
    const output = join(root, 'bundle');
    exportProjectBackup({ runtime, projectRoot, output });
    symlinkSync(
      join(output, 'resources', 'distilled', 'example.md'),
      join(output, 'resources', 'unlisted.md'),
    );
    expect(() => inspectProjectBackup(output)).toThrow(/symlink|linked|regular/i);

    const directoryBundle = join(root, 'directory-bundle');
    exportProjectBackup({ runtime, projectRoot, output: directoryBundle });
    mkdirSync(join(root, 'actual-directory'), { recursive: true });
    symlinkSync(
      join(root, 'actual-directory'),
      join(directoryBundle, 'resources', 'linked-dir'),
      'dir',
    );
    expect(() => inspectProjectBackup(directoryBundle)).toThrow(/symlink|linked|regular/i);

    const manifestBundle = join(root, 'manifest-bundle');
    exportProjectBackup({ runtime, projectRoot, output: manifestBundle });
    const manifestPath = join(manifestBundle, 'manifest.json');
    const manifestCopy = join(root, 'manifest-copy.json');
    writeFileSync(manifestCopy, readFileSync(manifestPath, 'utf8'));
    rmSync(manifestPath);
    linkSync(manifestCopy, manifestPath);
    expect(() => inspectProjectBackup(manifestBundle)).toThrow(/symlink|linked|regular/i);
  });

  test('rejects invalid UTF-8 even when lossy decoding would preserve its replacement digest', () => {
    const { root, runtime, projectRoot } = fixture();
    seedDurable(projectRoot, runtime);
    const output = join(root, 'bundle');
    exportProjectBackup({ runtime, projectRoot, output });
    expect(() => inspectProjectBackup(output)).not.toThrow();
    writeFileSync(join(output, 'resources', 'distilled', 'example.md'), Buffer.from([0xff]));
    expect(() => inspectProjectBackup(output)).toThrow(/utf|encoding|digest/i);
  });

  test('rejects merging an alias owned by another project without changing either identity', () => {
    const { root, runtime } = fixture();
    const stateRoot = runtime.stateRoot;
    const rootA = join(root, 'project-a');
    const rootB = join(root, 'project-b');
    mkdirSync(rootA, { recursive: true });
    mkdirSync(rootB, { recursive: true });
    const first = ensureProjectBinding({
      stateRoot,
      projectRoot: rootA,
      remoteUrls: ['git@github.com:Team/A.git'],
    });
    const second = ensureProjectBinding({
      stateRoot,
      projectRoot: rootB,
      remoteUrls: ['git@github.com:Team/B.git'],
    });
    const identityA = readFileSync(
      join(stateRoot, 'project-backup', 'identities', `${first.projectId}.json`),
      'utf8',
    );
    const identityB = readFileSync(
      join(stateRoot, 'project-backup', 'identities', `${second.projectId}.json`),
      'utf8',
    );

    expect(() =>
      ensureProjectBinding({
        stateRoot,
        projectRoot: rootA,
        remoteUrls: ['git@github.com:Team/B.git'],
      }),
    ).toThrow(/owned by another project|another project|conflict/i);
    expect(
      readFileSync(
        join(stateRoot, 'project-backup', 'identities', `${first.projectId}.json`),
        'utf8',
      ),
    ).toBe(identityA);
    expect(
      readFileSync(
        join(stateRoot, 'project-backup', 'identities', `${second.projectId}.json`),
        'utf8',
      ),
    ).toBe(identityB);
    expect(findIdentityByAliases(stateRoot, ['github.com/team/a'])?.projectId).toBe(
      first.projectId,
    );
    expect(findIdentityByAliases(stateRoot, ['github.com/team/b'])?.projectId).toBe(
      second.projectId,
    );
  });
});
