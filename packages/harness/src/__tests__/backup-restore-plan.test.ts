import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sha256Prefixed as sha256Text } from '@harnessmith/shared/text/sha256';
import { afterEach, expect, test } from 'vitest';
import { initTask } from '../commands/task/task.js';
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
import { calendarDate } from '../lib/filesystem/calendar-date.js';
import { resolveMemoryRoot } from '../lib/memory/core/memory-path.js';
import { renderHandoff } from '../lib/memory/handoff/memory-handoff.js';
import { initializeProjectMemory } from '../lib/project/project-memory.js';
import { harnessRuntime } from './helpers/harness.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'harnessmith-backup-restore-plan-'));
  roots.push(root);
  const runtime = harnessRuntime(root);
  const projectRoot = join(root, 'source-project');
  mkdirSync(projectRoot, { recursive: true });
  return { root, runtime, projectRoot };
}

function memoryDocument(title: string, status: 'active' | 'archived' = 'active'): string {
  return `---
title: ${title}
description: ${title} documents a restore plan collision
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

Content for ${title}.
`;
}

test('restore plan rejects resources that normalize to the same target path before apply', () => {
  const { root, runtime, projectRoot } = fixture();
  const today = calendarDate(runtime);
  const [year, month] = today.split('-');
  if (!year || !month) throw new Error('Expected calendar date parts');
  initializeProjectMemory(runtime, projectRoot);
  const memoryRoot = resolveMemoryRoot(runtime, projectRoot);
  mkdirSync(join(memoryRoot, 'inputs'), { recursive: true });
  writeFileSync(join(memoryRoot, 'inputs', 'collide.md'), memoryDocument('Active input'));
  const archivedDir = join(memoryRoot, '_archive', year, month, 'imports', 'inputs');
  mkdirSync(archivedDir, { recursive: true });
  writeFileSync(join(archivedDir, 'collide.md'), memoryDocument('Archived input', 'archived'));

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
  const duplicate = proposal.conflicts.filter(
    (conflict) => conflict.reasonCode === 'duplicate-target-path',
  );
  expect(duplicate.length).toBeGreaterThan(0);
  expect(
    proposal.resources.filter((resource) => resource.action === 'conflict').length,
  ).toBeGreaterThanOrEqual(2);

  expect(() =>
    applyProjectBackupRestore({
      runtime: targetRuntime,
      bundleRoot,
      projectRoot: targetRoot,
      proposalId: proposal.proposalId,
    }),
  ).toThrow(/conflict/i);
  expect(
    existsSync(
      join(
        resolveMemoryRoot(targetRuntime, targetRoot),
        '_archive',
        year,
        month,
        'imports',
        'inputs',
        'collide.md',
      ),
    ),
  ).toBe(false);
});

function seedTransferBundle() {
  const { root, runtime, projectRoot } = fixture();
  initTask(runtime, {
    project: projectRoot,
    id: 'source-task',
    objective: 'Bind transfer identity',
    acceptance: ['Reject identity mismatches'],
    nextAction: 'Verify the binding',
  });
  const bundleRoot = join(root, 'bundle');
  exportProjectBackup({ runtime, projectRoot, output: bundleRoot });
  return { root, runtime, bundleRoot };
}

function resealManifest(bundleRoot: string, current?: ProjectBackupManifest): void {
  const manifestPath = join(bundleRoot, 'manifest.json');
  const manifest =
    current ?? (JSON.parse(readFileSync(manifestPath, 'utf8')) as ProjectBackupManifest);
  manifest.sourceDigest = backupSourceDigest(manifest.resources);
  manifest.bundleDigest = backupBundleDigest(manifest);
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
}

test('task transfer rejects an internal source task id that differs from its filename', () => {
  const { root, runtime, bundleRoot } = seedTransferBundle();
  const briefPath = join(bundleRoot, 'resources', 'transfer', 'source-task.json');
  const brief = JSON.parse(readFileSync(briefPath, 'utf8')) as Record<string, unknown>;
  brief.sourceTaskId = 'impostor-task';
  const content = `${JSON.stringify(brief, null, 2)}\n`;
  writeFileSync(briefPath, content);
  const manifestPath = join(bundleRoot, 'manifest.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as ProjectBackupManifest;
  const resource = manifest.resources.find((entry) => entry.path === 'transfer/source-task.json');
  if (!resource) throw new Error('Expected transfer resource');
  resource.bytes = Buffer.byteLength(content);
  resource.sha256 = sha256Text(content);
  resealManifest(bundleRoot, manifest);

  const targetRoot = join(root, 'target-project');
  mkdirSync(targetRoot, { recursive: true });
  const proposal = planProjectBackupRestore({ runtime, bundleRoot, projectRoot: targetRoot });
  expect(
    proposal.conflicts.some((conflict) => conflict.reasonCode === 'transfer-identity-mismatch'),
  ).toBe(true);
  expect(() =>
    applyProjectBackupRestore({
      runtime,
      bundleRoot,
      projectRoot: targetRoot,
      proposalId: proposal.proposalId,
    }),
  ).toThrow(/conflict/i);
  expect(existsSync(join(targetRoot, '.agent-docs', 'working'))).toBe(false);
});

test('task transfer rejects a renamed brief file even when its content is self-consistent', () => {
  const { root, runtime, bundleRoot } = seedTransferBundle();
  const manifestPath = join(bundleRoot, 'manifest.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as ProjectBackupManifest;
  const resource = manifest.resources.find((entry) => entry.path === 'transfer/source-task.json');
  if (!resource) throw new Error('Expected transfer resource');
  const renamed = 'transfer/renamed-brief.json';
  renameSync(
    join(bundleRoot, 'resources', 'transfer', 'source-task.json'),
    join(bundleRoot, 'resources', ...renamed.split('/')),
  );
  resource.path = renamed;
  resealManifest(bundleRoot, manifest);

  const targetRoot = join(root, 'target-project');
  mkdirSync(targetRoot, { recursive: true });
  const proposal = planProjectBackupRestore({ runtime, bundleRoot, projectRoot: targetRoot });
  expect(
    proposal.conflicts.some((conflict) => conflict.reasonCode === 'transfer-identity-mismatch'),
  ).toBe(true);
  expect(() =>
    applyProjectBackupRestore({
      runtime,
      bundleRoot,
      projectRoot: targetRoot,
      proposalId: proposal.proposalId,
    }),
  ).toThrow(/conflict/i);
  expect(existsSync(join(targetRoot, '.agent-docs', 'working'))).toBe(false);
});

const handoffSessionPath = 'sessions/2026/11/20/plan-session.md';

function seedHandoffBundle(profile: 'durable' | 'full' = 'durable') {
  const { root, runtime, projectRoot } = fixture();
  initTask(runtime, {
    project: projectRoot,
    id: 'source-task',
    objective: 'Bind handoff identity',
    acceptance: ['Reject drift'],
    nextAction: 'Resume the task work',
  });
  const handoffPath = join(
    resolveMemoryRoot(runtime, projectRoot),
    ...handoffSessionPath.split('/'),
  );
  mkdirSync(join(handoffPath, '..'), { recursive: true });
  writeFileSync(
    handoffPath,
    renderHandoff(
      runtime,
      {
        session: 'plan-session',
        taskId: 'source-task',
        title: 'Plan handoff',
        objective: 'Plan objective',
        completed: 'Captured.',
        next: 'Resume the task work',
        reason: 'phase',
        status: 'active',
      },
      { sessionId: 'plan-session', sessionBase: 'plan-session', generation: 1 },
      projectRoot,
      '2026-11-20',
      '2026-11-20',
    ),
  );
  const bundleRoot = join(root, 'bundle');
  const manifest = exportProjectBackup({
    runtime,
    projectRoot,
    output: bundleRoot,
    ...(profile === 'full' ? { profile, includeSensitive: true } : {}),
  });
  return { root, runtime, bundleRoot, manifest };
}

function tamperBriefResource(
  bundleRoot: string,
  manifest: ProjectBackupManifest,
  resourcePath: string,
  mutate: (brief: Record<string, unknown>) => void,
): void {
  const resource = manifest.resources.find((entry) => entry.path === resourcePath);
  if (!resource) throw new Error(`Expected resource: ${resourcePath}`);
  const filePath = join(bundleRoot, 'resources', ...resourcePath.split('/'));
  const brief = JSON.parse(readFileSync(filePath, 'utf8')) as Record<string, unknown>;
  mutate(brief);
  const content = `${JSON.stringify(brief, null, 2)}\n`;
  writeFileSync(filePath, content);
  resource.bytes = Buffer.byteLength(content);
  resource.sha256 = sha256Text(content);
  resealManifest(bundleRoot, manifest);
}

test('handoff next-action drift against its task brief conflicts before any write', () => {
  const { root, runtime, bundleRoot, manifest } = seedHandoffBundle();
  const handoffResource = manifest.resources.find((entry) =>
    entry.path.startsWith('transfer/handoffs/'),
  );
  if (!handoffResource) throw new Error('Expected handoff transfer resource');
  tamperBriefResource(bundleRoot, manifest, handoffResource.path, (brief) => {
    brief.nextAction = 'A drifted next step';
  });

  const targetRoot = join(root, 'target-project');
  mkdirSync(targetRoot, { recursive: true });
  const proposal = planProjectBackupRestore({ runtime, bundleRoot, projectRoot: targetRoot });
  expect(proposal.conflicts.some((conflict) => conflict.reasonCode === 'handoff-task-drift')).toBe(
    true,
  );
  expect(() =>
    applyProjectBackupRestore({
      runtime,
      bundleRoot,
      projectRoot: targetRoot,
      proposalId: proposal.proposalId,
    }),
  ).toThrow(/conflict/i);
  expect(existsSync(join(targetRoot, '.agent-docs', 'working'))).toBe(false);
  expect(existsSync(join(targetRoot, '.agent-docs', 'sessions'))).toBe(false);
});

test('a locally owned handoff target conflicts instead of being overwritten', () => {
  const { root, runtime, bundleRoot, manifest } = seedHandoffBundle();
  const targetRoot = join(root, 'target-project');
  mkdirSync(targetRoot, { recursive: true });
  initializeProjectMemory(runtime, targetRoot, { projectId: manifest.project.projectId });
  const digest12 = createHash('sha256')
    .update(`${manifest.bundleDigest}\0${handoffSessionPath}`)
    .digest('hex')
    .slice(0, 12);
  const today = calendarDate(runtime);
  const handoffTarget = join(
    resolveMemoryRoot(runtime, targetRoot),
    'sessions',
    ...today.split('-'),
    `restore-${digest12}.md`,
  );
  mkdirSync(join(handoffTarget, '..'), { recursive: true });
  writeFileSync(handoffTarget, memoryDocument('Locally owned handoff'));

  const proposal = planProjectBackupRestore({ runtime, bundleRoot, projectRoot: targetRoot });
  expect(
    proposal.conflicts.some(
      (conflict) =>
        conflict.reasonCode === 'target-content-conflict' && conflict.path === handoffTarget,
    ),
  ).toBe(true);
  expect(() =>
    applyProjectBackupRestore({
      runtime,
      bundleRoot,
      projectRoot: targetRoot,
      proposalId: proposal.proposalId,
    }),
  ).toThrow(/conflict/i);
  expect(readFileSync(handoffTarget, 'utf8')).toBe(memoryDocument('Locally owned handoff'));
});

test('a transfer brief with invalid JSON is rejected before planning', () => {
  const { root, runtime, bundleRoot } = seedTransferBundle();
  const manifestPath = join(bundleRoot, 'manifest.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as ProjectBackupManifest;
  const resource = manifest.resources.find((entry) => entry.path === 'transfer/source-task.json');
  if (!resource) throw new Error('Expected transfer resource');
  const content = 'this is not JSON';
  writeFileSync(join(bundleRoot, 'resources', 'transfer', 'source-task.json'), content);
  resource.bytes = Buffer.byteLength(content);
  resource.sha256 = sha256Text(content);
  resealManifest(bundleRoot, manifest);

  const targetRoot = join(root, 'target-project');
  mkdirSync(targetRoot, { recursive: true });
  expect(() => planProjectBackupRestore({ runtime, bundleRoot, projectRoot: targetRoot })).toThrow(
    /JSON/i,
  );
  expect(existsSync(join(targetRoot, '.agent-docs', 'working'))).toBe(false);
});

test('a non-file restore target is rejected as unsafe', () => {
  const { root, runtime, projectRoot } = fixture();
  initializeProjectMemory(runtime, projectRoot);
  const sourceMemoryRoot = resolveMemoryRoot(runtime, projectRoot);
  mkdirSync(join(sourceMemoryRoot, 'distilled'), { recursive: true });
  writeFileSync(
    join(sourceMemoryRoot, 'distilled', 'example.md'),
    memoryDocument('Example finding'),
  );
  const bundleRoot = join(root, 'bundle');
  const manifest = exportProjectBackup({ runtime, projectRoot, output: bundleRoot });

  const targetRoot = join(root, 'target-project');
  mkdirSync(targetRoot, { recursive: true });
  const targetRuntime = harnessRuntime(join(root, 'target-home'));
  initializeProjectMemory(targetRuntime, targetRoot, {
    projectId: manifest.project.projectId,
    identityHint: manifest.project,
  });
  mkdirSync(join(resolveMemoryRoot(targetRuntime, targetRoot), 'distilled', 'example.md'), {
    recursive: true,
  });
  expect(() =>
    planProjectBackupRestore({ runtime: targetRuntime, bundleRoot, projectRoot: targetRoot }),
  ).toThrow(/Unsafe restore target/);
});

test('a sensitive handoff with a mismatched session filename falls back to the imports archive', () => {
  const { root, runtime, bundleRoot, manifest } = seedHandoffBundle('full');
  const resource = manifest.resources.find((entry) => entry.path === handoffSessionPath);
  if (!resource) throw new Error('Expected raw sensitive handoff resource');
  const filePath = join(bundleRoot, 'resources', ...handoffSessionPath.split('/'));
  const content = readFileSync(filePath, 'utf8').replace(
    'session-id: plan-session',
    'session-id: other-identity',
  );
  writeFileSync(filePath, content);
  resource.bytes = Buffer.byteLength(content);
  resource.sha256 = sha256Text(content);
  resealManifest(bundleRoot, manifest);

  const targetRoot = join(root, 'target-project');
  mkdirSync(targetRoot, { recursive: true });
  const proposal = planProjectBackupRestore({ runtime, bundleRoot, projectRoot: targetRoot });
  const planned = proposal.resources.find((entry) => entry.path === handoffSessionPath);
  expect(planned?.targetPath).toContain(join('_archive', '2026', '11', 'imports', 'sessions'));
  expect(planned?.targetPath.endsWith(join('2026', '11', '20', 'plan-session.md'))).toBe(true);
});
