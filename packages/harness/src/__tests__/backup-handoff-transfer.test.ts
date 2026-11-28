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
import { parseFrontmatter, updateFrontmatter } from '../lib/contract/frontmatter.js';
import { calendarDate } from '../lib/filesystem/calendar-date.js';
import { removeCoreReference } from '../lib/memory/core/memory-core.js';
import { resolveMemoryRoot } from '../lib/memory/core/memory-path.js';
import { validateMemoryPreflight } from '../lib/memory/core/memory-preflight.js';
import { renderHandoff } from '../lib/memory/handoff/memory-handoff.js';
import { readTask } from '../lib/task/task-store.js';
import {
  assertAcceptanceEvidenceRole,
  workflowRelationsForProject,
} from '../lib/workflow/workflow-relations.js';
import { harnessRuntime } from './helpers/harness.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const sensitiveMarkers = [
  'SENSITIVE-FACT-TEXT',
  'SENSITIVE-DECISION-TEXT',
  'SENSITIVE-VERIFICATION-TEXT',
  'SENSITIVE-OPEN-TEXT',
  'SENSITIVE-COMPLETED-TEXT',
];

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'harnessmith-backup-handoff-'));
  roots.push(root);
  const runtime = harnessRuntime(root);
  const projectRoot = join(root, 'source-project');
  mkdirSync(projectRoot, { recursive: true });
  return { root, runtime, projectRoot };
}

function seedTask(projectRoot: string, runtime: ReturnType<typeof harnessRuntime>): void {
  initTask(runtime, {
    project: projectRoot,
    id: 'source-task',
    objective: 'Continue the transferred task',
    acceptance: ['Re-verify in the new workspace'],
    nextAction: 'Resume the task work',
  });
}

function writeHandoff(
  projectRoot: string,
  runtime: ReturnType<typeof harnessRuntime>,
  {
    session = 'source-session',
    taskId = 'source-task',
    status = 'active',
    objective = 'Restore the handoff objective',
    next = 'Resume the task work',
    date = '2026-11-20',
  }: {
    session?: string;
    taskId?: string;
    status?: 'active' | 'blocked';
    objective?: string;
    next?: string;
    date?: string;
  } = {},
): string {
  const [year, month, day] = date.split('-');
  if (!year || !month || !day) throw new Error('Expected handoff date parts');
  const path = join(
    resolveMemoryRoot(runtime, projectRoot),
    'sessions',
    year,
    month,
    day,
    `${session}.md`,
  );
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(
    path,
    renderHandoff(
      runtime,
      {
        session,
        ...(taskId === '' ? {} : { taskId }),
        title: 'Source handoff',
        objective,
        completed: 'SENSITIVE-COMPLETED-TEXT must never leave the source machine.',
        facts: 'SENSITIVE-FACT-TEXT must never leave the source machine.',
        decisions: 'SENSITIVE-DECISION-TEXT must never leave the source machine.',
        verification: 'SENSITIVE-VERIFICATION-TEXT must never leave the source machine.',
        open: 'SENSITIVE-OPEN-TEXT must never leave the source machine.',
        next,
        reason: 'phase',
        status,
      },
      { sessionId: session, sessionBase: session, generation: 1 },
      projectRoot,
      date,
      date,
    ),
  );
  return path;
}

function handoffFiles(memoryRoot: string): string[] {
  const sessions = join(memoryRoot, 'sessions');
  if (!existsSync(sessions)) return [];
  return readdirSync(sessions, { recursive: true })
    .map(String)
    .filter((path) => path.endsWith('.md'))
    .map((path) => join(sessions, path));
}

test('export replaces an active handoff with a sanitised transfer brief coordinated with the task', () => {
  const { root, runtime, projectRoot } = fixture();
  seedTask(projectRoot, runtime);
  const handoffPath = writeHandoff(projectRoot, runtime);
  const bundleRoot = join(root, 'bundle');
  const manifest = exportProjectBackup({ runtime, projectRoot, output: bundleRoot });

  const handoffResource = manifest.resources.find((resource) =>
    resource.path.startsWith('transfer/handoffs/'),
  );
  expect(handoffResource?.role).toBe('transfer-brief');
  if (!handoffResource) throw new Error('Expected handoff transfer resource');
  const brief = JSON.parse(
    readFileSync(join(bundleRoot, 'resources', ...handoffResource.path.split('/')), 'utf8'),
  ) as Record<string, unknown>;
  expect(brief.format).toBe('harnessmith-handoff-transfer');
  expect(brief.schemaVersion).toBe(1);
  expect(brief.sourceTaskId).toBe('source-task');
  expect(brief.objective).toBe('Restore the handoff objective');
  expect(brief.nextAction).toBe('Resume the task work');
  expect(brief.status).toBe('active');
  expect(brief.sourceDigest).toBe(sha256Text(readFileSync(handoffPath, 'utf8')));
  const serialized = JSON.stringify(brief);
  for (const marker of sensitiveMarkers) expect(serialized).not.toContain(marker);
  expect(manifest.resources.some((resource) => resource.path.startsWith('sessions/'))).toBe(false);
  expect(
    manifest.resources.filter((resource) => resource.path === 'transfer/source-task.json'),
  ).toHaveLength(1);
});

test('export fails closed for handoffs with unknown, closed, or missing task bindings', () => {
  const unknown = fixture();
  seedTask(unknown.projectRoot, unknown.runtime);
  writeHandoff(unknown.projectRoot, unknown.runtime, { taskId: 'missing-task' });
  expect(() =>
    exportProjectBackup({
      runtime: unknown.runtime,
      projectRoot: unknown.projectRoot,
      output: join(unknown.root, 'bundle'),
    }),
  ).toThrow(/handoff.*task|task.*handoff/i);

  const unbound = fixture();
  seedTask(unbound.projectRoot, unbound.runtime);
  writeHandoff(unbound.projectRoot, unbound.runtime, { taskId: '' });
  expect(() =>
    exportProjectBackup({
      runtime: unbound.runtime,
      projectRoot: unbound.projectRoot,
      output: join(unbound.root, 'bundle'),
    }),
  ).toThrow(/handoff/i);

  const closed = fixture();
  seedTask(closed.projectRoot, closed.runtime);
  const closedMemoryRoot = resolveMemoryRoot(closed.runtime, closed.projectRoot);
  const task = readTask(closed.projectRoot, 'source-task', closedMemoryRoot).value;
  task.status = 'complete';
  for (const criterion of task.acceptance) criterion.status = 'passed';
  writeFileSync(
    join(closedMemoryRoot, 'working', 'source-task', 'task.json'),
    `${JSON.stringify(task, null, 2)}\n`,
  );
  const progressPath = join(closedMemoryRoot, 'working', 'source-task', 'progress.md');
  writeFileSync(
    progressPath,
    updateFrontmatter(readFileSync(progressPath, 'utf8'), { status: 'complete' }),
  );
  const corePath = join(closedMemoryRoot, 'core.md');
  writeFileSync(
    corePath,
    removeCoreReference(
      readFileSync(corePath, 'utf8'),
      'Active Work',
      'memory:working/source-task/progress',
      calendarDate(closed.runtime),
    ),
  );
  writeHandoff(closed.projectRoot, closed.runtime);
  expect(() =>
    exportProjectBackup({
      runtime: closed.runtime,
      projectRoot: closed.projectRoot,
      output: join(closed.root, 'bundle'),
    }),
  ).toThrow(/handoff.*closed|closed.*handoff/i);
});

test('export fails closed for a malformed active handoff instead of skipping it', () => {
  const { root, runtime, projectRoot } = fixture();
  seedTask(projectRoot, runtime);
  const path = join(
    resolveMemoryRoot(runtime, projectRoot),
    'sessions',
    '2026',
    '11',
    '20',
    'broken-session.md',
  );
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(
    path,
    `---
title: Broken handoff
description: A malformed active handoff
type: session-handoff
memory-kind: episode
status: active
owners: [test-owner]
created: '2026-11-20'
updated: '2026-11-20'
project: source-project
tags: [handoff]
scope: []
source-refs: []
source-of-truth: false
schema-version: 1
session-id: broken-session
session-base: broken-session
handoff-generation: 1
session-queryable: false
checkpoint-reason: phase
snapshot-mode: replace
task-id: source-task
---

# 当前目标

Only the objective section exists.
`,
  );
  expect(() => exportProjectBackup({ runtime, projectRoot, output: join(root, 'bundle') })).toThrow(
    /handoff/i,
  );
});

test('restore creates a pending task and a replace handoff bound to it without orphan references', () => {
  const { root, runtime, projectRoot } = fixture();
  seedTask(projectRoot, runtime);
  writeHandoff(projectRoot, runtime);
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
  expect(proposal.conflicts).toEqual([]);
  const result = applyProjectBackupRestore({
    runtime: targetRuntime,
    bundleRoot,
    projectRoot: targetRoot,
    proposalId: proposal.proposalId,
  });
  expect(result.taskIds).toHaveLength(1);
  const [taskId] = result.taskIds;
  if (!taskId) throw new Error('Expected transferred task');
  expect(taskId).not.toBe('source-task');
  const targetMemory = resolveMemoryRoot(targetRuntime, targetRoot);
  const task = readTask(targetRoot, taskId, targetMemory).value;
  expect(task.objective).toBe('Continue the transferred task');
  expect(task.status).toBe('in_progress');
  expect(task.acceptance.every((criterion) => criterion.status === 'pending')).toBe(true);
  expect(task.acceptance.every((criterion) => criterion.evidence.length === 0)).toBe(true);

  const restoredHandoffs = handoffFiles(targetMemory);
  expect(restoredHandoffs).toHaveLength(1);
  const [handoff] = restoredHandoffs;
  if (!handoff) throw new Error('Expected restored handoff');
  const content = readFileSync(handoff, 'utf8');
  const metadata = parseFrontmatter(content);
  expect(metadata.get('task-id')).toBe(taskId);
  expect(metadata.get('snapshot-mode')).toBe('replace');
  expect(metadata.get('status')).toBe('active');
  expect(content).toContain('Restore the handoff objective');
  expect(content).toContain('Resume the task work');
  for (const marker of sensitiveMarkers) expect(content).not.toContain(marker);
  const today = calendarDate(targetRuntime);
  expect(handoff.startsWith(join(targetMemory, 'sessions', ...today.split('-')))).toBe(true);
  expect(workflowRelationsForProject(targetRoot, targetMemory).conflicts).toEqual([]);
  expect(() => validateMemoryPreflight(targetMemory, 'project')).not.toThrow();
  expect(() => assertAcceptanceEvidenceRole(targetRoot, handoff, targetMemory)).toThrow(/handoff/i);
  const coreContent = readFileSync(join(targetMemory, 'core.md'), 'utf8');
  expect(coreContent).toContain('Recent Handoffs');
  expect(coreContent).toContain(taskId);

  const repeated = applyProjectBackupRestore({
    runtime: targetRuntime,
    bundleRoot,
    projectRoot: targetRoot,
    proposalId: proposal.proposalId,
  });
  expect(repeated.taskIds).toEqual(result.taskIds);
  expect(handoffFiles(targetMemory)).toHaveLength(1);
  const taskFiles = readdirSync(join(targetMemory, 'working'), { recursive: true })
    .map(String)
    .filter((path) => path.endsWith('task.json'));
  expect(taskFiles).toHaveLength(1);
});

test('a handoff brief without its task transfer conflicts instead of constructing a task', () => {
  const { root, runtime, projectRoot } = fixture();
  seedTask(projectRoot, runtime);
  writeHandoff(projectRoot, runtime);
  const bundleRoot = join(root, 'bundle');
  exportProjectBackup({ runtime, projectRoot, output: bundleRoot });

  const manifestPath = join(bundleRoot, 'manifest.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as ProjectBackupManifest;
  manifest.resources = manifest.resources.filter(
    (resource) => resource.path !== 'transfer/source-task.json',
  );
  manifest.contentClasses = manifest.contentClasses.filter((role) =>
    manifest.resources.some((resource) => resource.role === role),
  );
  rmSync(join(bundleRoot, 'resources', 'transfer', 'source-task.json'));
  manifest.sourceDigest = backupSourceDigest(manifest.resources);
  manifest.bundleDigest = backupBundleDigest(manifest);
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

  const targetRoot = join(root, 'target-project');
  mkdirSync(targetRoot, { recursive: true });
  const proposal = planProjectBackupRestore({ runtime, bundleRoot, projectRoot: targetRoot });
  expect(
    proposal.conflicts.some((conflict) => conflict.reasonCode === 'handoff-task-transfer-missing'),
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

test('a blocked handoff keeps its status and full export still archives the raw history', () => {
  const { root, runtime, projectRoot } = fixture();
  seedTask(projectRoot, runtime);
  writeHandoff(projectRoot, runtime, { status: 'blocked' });
  const bundleRoot = join(root, 'bundle');
  const manifest = exportProjectBackup({
    runtime,
    projectRoot,
    output: bundleRoot,
    profile: 'full',
    includeSensitive: true,
  });
  expect(
    manifest.resources.some(
      (resource) => resource.role === 'sensitive-history' && resource.path.startsWith('sessions/'),
    ),
  ).toBe(true);
  const briefResource = manifest.resources.find((resource) =>
    resource.path.startsWith('transfer/handoffs/'),
  );
  if (!briefResource) throw new Error('Expected handoff transfer resource');
  const brief = JSON.parse(
    readFileSync(join(bundleRoot, 'resources', ...briefResource.path.split('/')), 'utf8'),
  ) as Record<string, unknown>;
  expect(brief.status).toBe('blocked');

  const targetRoot = join(root, 'target-project');
  mkdirSync(targetRoot, { recursive: true });
  const targetRuntime = harnessRuntime(join(root, 'target-home'));
  const proposal = planProjectBackupRestore({
    runtime: targetRuntime,
    bundleRoot,
    projectRoot: targetRoot,
  });
  expect(proposal.conflicts).toEqual([]);
  applyProjectBackupRestore({
    runtime: targetRuntime,
    bundleRoot,
    projectRoot: targetRoot,
    proposalId: proposal.proposalId,
  });
  const targetMemory = resolveMemoryRoot(targetRuntime, targetRoot);
  const [handoff] = handoffFiles(targetMemory);
  if (!handoff) throw new Error('Expected restored handoff');
  expect(parseFrontmatter(readFileSync(handoff, 'utf8')).get('status')).toBe('blocked');
  const archived = readdirSync(join(targetMemory, '_archive'), { recursive: true })
    .map(String)
    .filter((path) => path.endsWith('.md') && path.includes('sessions'));
  expect(archived.length).toBeGreaterThan(0);
  expect(() => validateMemoryPreflight(targetMemory, 'project')).not.toThrow();
  expect(workflowRelationsForProject(targetRoot, targetMemory).conflicts).toEqual([]);
});

test('a handoff bound to a task brief with a mismatched internal id never writes task or handoff', () => {
  const { root, runtime, projectRoot } = fixture();
  seedTask(projectRoot, runtime);
  writeHandoff(projectRoot, runtime);
  const bundleRoot = join(root, 'bundle');
  exportProjectBackup({ runtime, projectRoot, output: bundleRoot });

  // Keep the filename transfer/source-task.json but swap the internal source
  // task id, then reseal all digests so the bundle stays structurally valid.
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
  manifest.sourceDigest = backupSourceDigest(manifest.resources);
  manifest.bundleDigest = backupBundleDigest(manifest);
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

  const targetRoot = join(root, 'target-project');
  mkdirSync(targetRoot, { recursive: true });
  const proposal = planProjectBackupRestore({ runtime, bundleRoot, projectRoot: targetRoot });
  expect(
    proposal.conflicts.some((conflict) => conflict.reasonCode === 'handoff-task-binding-mismatch'),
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
  expect(existsSync(join(targetRoot, '.agent-docs', 'sessions'))).toBe(false);
});
