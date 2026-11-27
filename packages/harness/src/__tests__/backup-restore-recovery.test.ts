import { createHash } from 'node:crypto';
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
import { afterEach, expect, test } from 'vitest';
import { initTask } from '../commands/task/task.js';
import { exportProjectBackup } from '../lib/backup/backup-export.js';
import {
  applyProjectBackupRestore,
  planProjectBackupRestore,
} from '../lib/backup/backup-restore.js';
import { ensureProjectBinding } from '../lib/backup/identity.js';
import { hasCompletedTransfer, writePendingRestore } from '../lib/backup/restore-journal.js';
import { removeCoreReference } from '../lib/memory/memory-core.js';
import { storePath } from '../lib/memory/project-registry-files.js';
import { initializeProjectMemory } from '../lib/project/project-memory.js';
import { calendarDate } from '../runtime.js';
import { harnessRuntime } from './helpers/harness.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function memoryDocument(title: string): string {
  return `---
title: ${title}
description: ${title} validates recoverable restore finalization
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

Recoverable restore content.
`;
}

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'harnessmith-backup-recovery-'));
  roots.push(root);
  const runtime = harnessRuntime(root);
  const projectRoot = join(root, 'source');
  mkdirSync(projectRoot, { recursive: true });
  initTask(runtime, {
    project: projectRoot,
    id: 'source-task',
    objective: 'Recover a partially finalized restore',
    acceptance: ['Retry the same proposal'],
    nextAction: 'Verify the recovered restore',
  });
  mkdirSync(join(projectRoot, '.agent-docs', 'distilled'), { recursive: true });
  writeFileSync(
    join(projectRoot, '.agent-docs', 'distilled', 'example.md'),
    memoryDocument('Example finding'),
  );
  return { root, runtime, projectRoot };
}

function journalPath(stateRoot: string, proposalId: string): string {
  return join(
    stateRoot,
    'project-backup',
    'restores',
    `${createHash('sha256').update(proposalId).digest('hex')}.json`,
  );
}

function preparedTarget(
  root: string,
  runtime: ReturnType<typeof harnessRuntime>,
  bundleRoot: string,
) {
  const manifest = JSON.parse(readFileSync(join(bundleRoot, 'manifest.json'), 'utf8')) as {
    project: { projectId: string; displayName: string; remoteAliases: string[] };
  };
  const targetRoot = join(root, 'target');
  mkdirSync(targetRoot, { recursive: true });
  ensureProjectBinding({
    stateRoot: runtime.stateRoot,
    projectRoot: targetRoot,
    remoteUrls: [],
    projectId: manifest.project.projectId,
    identityHint: manifest.project,
  });
  const validStore = readFileSync(storePath(runtime.stateRoot), 'utf8');
  const proposal = planProjectBackupRestore({ runtime, bundleRoot, projectRoot: targetRoot });
  return { targetRoot, validStore, proposal };
}

function breakFinalization(runtime: ReturnType<typeof harnessRuntime>): void {
  writeFileSync(
    storePath(runtime.stateRoot),
    JSON.stringify({
      schemaVersion: 1,
      storeId: 'store_00000000-0000-4000-8000-000000000000',
      createdAt: new Date().toISOString(),
    }),
  );
}

function removeRestoredDocument(
  targetRoot: string,
  runtime: ReturnType<typeof harnessRuntime>,
): string {
  const document = join(targetRoot, '.agent-docs', 'distilled', 'example.md');
  rmSync(document);
  const corePath = join(targetRoot, '.agent-docs', 'core.md');
  writeFileSync(
    corePath,
    removeCoreReference(
      readFileSync(corePath, 'utf8'),
      'Distilled Memory',
      'memory:distilled/example',
      calendarDate(runtime),
    ),
  );
  return document;
}

test('a finalization failure stays retryable with the same proposal and completes safely', () => {
  const { root, runtime, projectRoot } = fixture();
  const bundleRoot = join(root, 'bundle');
  exportProjectBackup({ runtime, projectRoot, output: bundleRoot });
  const { targetRoot, validStore, proposal } = preparedTarget(root, runtime, bundleRoot);

  breakFinalization(runtime);
  expect(() =>
    applyProjectBackupRestore({
      runtime,
      bundleRoot,
      projectRoot: targetRoot,
      proposalId: proposal.proposalId,
    }),
  ).toThrow(/finalization failed/i);

  const pending = JSON.parse(
    readFileSync(journalPath(runtime.stateRoot, proposal.proposalId), 'utf8'),
  );
  expect(pending.phase).toBe('pending');
  expect(pending.bundleDigest).toBe(proposal.bundleDigest);
  expect(pending.targetProjectRoot).toBe(targetRoot);
  expect(Array.isArray(pending.taskIds)).toBe(true);
  expect(pending.taskIds.length).toBe(1);

  const taskFilesBefore = readdirSync(join(targetRoot, '.agent-docs', 'working'), {
    recursive: true,
  })
    .map(String)
    .filter((path) => path.endsWith('task.json'));
  expect(taskFilesBefore).toHaveLength(1);
  const documentBefore = readFileSync(
    join(targetRoot, '.agent-docs', 'distilled', 'example.md'),
    'utf8',
  );

  writeFileSync(storePath(runtime.stateRoot), validStore);
  const result = applyProjectBackupRestore({
    runtime,
    bundleRoot,
    projectRoot: targetRoot,
    proposalId: proposal.proposalId,
  });
  expect(result.taskIds).toEqual(pending.taskIds);
  expect(result.projectId).toBe(proposal.sourceProjectId);
  const taskFilesAfter = readdirSync(join(targetRoot, '.agent-docs', 'working'), {
    recursive: true,
  })
    .map(String)
    .filter((path) => path.endsWith('task.json'));
  expect(taskFilesAfter).toEqual(taskFilesBefore);
  expect(readFileSync(join(targetRoot, '.agent-docs', 'distilled', 'example.md'), 'utf8')).toBe(
    documentBefore,
  );
  const completed = JSON.parse(
    readFileSync(journalPath(runtime.stateRoot, proposal.proposalId), 'utf8'),
  );
  expect(completed.phase).toBe('complete');
  expect(typeof completed.completedAt).toBe('string');

  const repeated = applyProjectBackupRestore({
    runtime,
    bundleRoot,
    projectRoot: targetRoot,
    proposalId: proposal.proposalId,
  });
  expect(repeated.taskIds).toEqual(result.taskIds);
});

test('a pending journal never extends apply permission to another bundle or target', () => {
  const { root, runtime, projectRoot } = fixture();
  const bundleRoot = join(root, 'bundle');
  exportProjectBackup({ runtime, projectRoot, output: bundleRoot });
  const { targetRoot, validStore, proposal } = preparedTarget(root, runtime, bundleRoot);
  breakFinalization(runtime);
  expect(() =>
    applyProjectBackupRestore({
      runtime,
      bundleRoot,
      projectRoot: targetRoot,
      proposalId: proposal.proposalId,
    }),
  ).toThrow(/finalization failed/i);
  writeFileSync(storePath(runtime.stateRoot), validStore);

  writeFileSync(
    join(projectRoot, '.agent-docs', 'distilled', 'example.md'),
    memoryDocument('Changed finding'),
  );
  const otherBundle = join(root, 'other-bundle');
  exportProjectBackup({ runtime, projectRoot, output: otherBundle });
  expect(() =>
    applyProjectBackupRestore({
      runtime,
      bundleRoot: otherBundle,
      projectRoot: targetRoot,
      proposalId: proposal.proposalId,
    }),
  ).toThrow(/journal identity|stale|proposal/i);
  expect(
    readFileSync(join(targetRoot, '.agent-docs', 'distilled', 'example.md'), 'utf8'),
  ).toContain('Recoverable restore content.');

  const otherTarget = join(root, 'other-target');
  mkdirSync(otherTarget, { recursive: true });
  expect(() =>
    applyProjectBackupRestore({
      runtime,
      bundleRoot,
      projectRoot: otherTarget,
      proposalId: proposal.proposalId,
    }),
  ).toThrow(/journal identity|stale|proposal/i);
});

test('drifted journal task identities conflict instead of resuming finalization', () => {
  const { root, runtime, projectRoot } = fixture();
  const bundleRoot = join(root, 'bundle');
  exportProjectBackup({ runtime, projectRoot, output: bundleRoot });
  const { targetRoot, validStore, proposal } = preparedTarget(root, runtime, bundleRoot);
  breakFinalization(runtime);
  expect(() =>
    applyProjectBackupRestore({
      runtime,
      bundleRoot,
      projectRoot: targetRoot,
      proposalId: proposal.proposalId,
    }),
  ).toThrow(/finalization failed/i);
  writeFileSync(storePath(runtime.stateRoot), validStore);

  const path = journalPath(runtime.stateRoot, proposal.proposalId);
  const journal = JSON.parse(readFileSync(path, 'utf8'));
  writeFileSync(path, JSON.stringify({ ...journal, taskIds: ['transfer-drifted-task'] }));
  expect(() =>
    applyProjectBackupRestore({
      runtime,
      bundleRoot,
      projectRoot: targetRoot,
      proposalId: proposal.proposalId,
    }),
  ).toThrow(/journal identity does not match/i);
});

test('a pending journal written before content apply still allows the first apply to proceed', () => {
  const { root, runtime, projectRoot } = fixture();
  const bundleRoot = join(root, 'bundle');
  exportProjectBackup({ runtime, projectRoot, output: bundleRoot });
  const targetRoot = join(root, 'target');
  mkdirSync(targetRoot, { recursive: true });
  const proposal = planProjectBackupRestore({ runtime, bundleRoot, projectRoot: targetRoot });
  writePendingRestore(runtime.stateRoot, proposal);

  const result = applyProjectBackupRestore({
    runtime,
    bundleRoot,
    projectRoot: targetRoot,
    proposalId: proposal.proposalId,
  });
  expect(result.taskIds).toHaveLength(1);
  const completed = JSON.parse(
    readFileSync(journalPath(runtime.stateRoot, proposal.proposalId), 'utf8'),
  );
  expect(completed.phase).toBe('complete');
  const taskFiles = readdirSync(join(targetRoot, '.agent-docs', 'working'), { recursive: true })
    .map(String)
    .filter((path) => path.endsWith('task.json'));
  expect(taskFiles).toHaveLength(1);
});

test('tampered journal phase and timestamps are rejected instead of trusted', () => {
  const { root, runtime, projectRoot } = fixture();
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
  if (!taskId) throw new Error('Expected transferred task');
  const path = journalPath(runtime.stateRoot, proposal.proposalId);
  const journal = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;

  writeFileSync(path, JSON.stringify({ ...journal, phase: 'bogus' }));
  expect(() => hasCompletedTransfer(runtime.stateRoot, proposal, taskId)).toThrow(
    /Invalid restore journal phase/,
  );

  const withoutCompletedAt: Record<string, unknown> = { ...journal, phase: 'complete' };
  delete withoutCompletedAt.completedAt;
  writeFileSync(path, JSON.stringify(withoutCompletedAt));
  expect(() => hasCompletedTransfer(runtime.stateRoot, proposal, taskId)).toThrow(
    /Invalid restore journal completion time/,
  );

  const withoutStartedAt: Record<string, unknown> = { ...journal, phase: 'pending' };
  delete withoutStartedAt.startedAt;
  delete withoutStartedAt.completedAt;
  writeFileSync(path, JSON.stringify(withoutStartedAt));
  expect(() => hasCompletedTransfer(runtime.stateRoot, proposal, taskId)).toThrow(
    /Invalid restore journal start time/,
  );
});

test('a completed journal never re-authorizes content writes after target drift', () => {
  const { root, runtime, projectRoot } = fixture();
  const bundleRoot = join(root, 'bundle');
  exportProjectBackup({ runtime, projectRoot, output: bundleRoot });
  const targetRoot = join(root, 'target');
  mkdirSync(targetRoot, { recursive: true });
  const proposal = planProjectBackupRestore({ runtime, bundleRoot, projectRoot: targetRoot });
  applyProjectBackupRestore({
    runtime,
    bundleRoot,
    projectRoot: targetRoot,
    proposalId: proposal.proposalId,
  });
  const document = removeRestoredDocument(targetRoot, runtime);

  expect(() =>
    applyProjectBackupRestore({
      runtime,
      bundleRoot,
      projectRoot: targetRoot,
      proposalId: proposal.proposalId,
    }),
  ).toThrow(/stale|changed|no longer applicable/i);
  expect(existsSync(document)).toBe(false);
});

test('partial content loss is re-applied while an intact transferred task is skipped', () => {
  const { root, runtime, projectRoot } = fixture();
  const bundleRoot = join(root, 'bundle');
  exportProjectBackup({ runtime, projectRoot, output: bundleRoot });
  const targetRoot = join(root, 'target');
  mkdirSync(targetRoot, { recursive: true });
  const proposal = planProjectBackupRestore({ runtime, bundleRoot, projectRoot: targetRoot });
  const first = applyProjectBackupRestore({
    runtime,
    bundleRoot,
    projectRoot: targetRoot,
    proposalId: proposal.proposalId,
  });
  const document = removeRestoredDocument(targetRoot, runtime);

  const fresh = planProjectBackupRestore({ runtime, bundleRoot, projectRoot: targetRoot });
  expect(fresh.conflicts).toEqual([]);
  expect(fresh.resources.find((resource) => resource.role === 'transfer-brief')?.action).toBe(
    'already-present',
  );
  const result = applyProjectBackupRestore({
    runtime,
    bundleRoot,
    projectRoot: targetRoot,
    proposalId: fresh.proposalId,
  });
  expect(result.taskIds).toEqual(first.taskIds);
  expect(existsSync(document)).toBe(true);
  const taskFiles = readdirSync(join(targetRoot, '.agent-docs', 'working'), { recursive: true })
    .map(String)
    .filter((path) => path.endsWith('task.json'));
  expect(taskFiles).toHaveLength(1);
});

test('an empty bundle restores binding and journal without content writes', () => {
  const root = mkdtempSync(join(tmpdir(), 'harnessmith-backup-recovery-empty-'));
  roots.push(root);
  const runtime = harnessRuntime(root);
  const projectRoot = join(root, 'source');
  mkdirSync(projectRoot, { recursive: true });
  initializeProjectMemory(runtime, projectRoot);
  const bundleRoot = join(root, 'bundle');
  const manifest = exportProjectBackup({ runtime, projectRoot, output: bundleRoot });
  expect(manifest.resources).toEqual([]);

  const targetRoot = join(root, 'target');
  mkdirSync(targetRoot, { recursive: true });
  const proposal = planProjectBackupRestore({ runtime, bundleRoot, projectRoot: targetRoot });
  expect(proposal.conflicts).toEqual([]);
  const result = applyProjectBackupRestore({
    runtime,
    bundleRoot,
    projectRoot: targetRoot,
    proposalId: proposal.proposalId,
  });
  expect(result.importedPaths).toEqual([]);
  expect(result.taskIds).toEqual([]);
  expect(result.projectId).toBe(proposal.sourceProjectId);
  expect(existsSync(join(targetRoot, '.agent-docs', 'working'))).toBe(false);
  expect(existsSync(join(targetRoot, '.agent-docs', 'sessions'))).toBe(false);
  const journal = JSON.parse(
    readFileSync(journalPath(runtime.stateRoot, proposal.proposalId), 'utf8'),
  );
  expect(journal.phase).toBe('complete');
  expect(journal.taskIds).toEqual([]);
});

test('a legacy journal without phase fields remains a valid completed restore', () => {
  const { root, runtime, projectRoot } = fixture();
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
  if (!taskId) throw new Error('Expected transferred task');

  const path = journalPath(runtime.stateRoot, proposal.proposalId);
  const legacy = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
  delete legacy.phase;
  delete legacy.startedAt;
  delete legacy.targetMemoryRoot;
  writeFileSync(path, JSON.stringify(legacy));

  expect(hasCompletedTransfer(runtime.stateRoot, proposal, taskId)).toBe(true);
  const repeated = applyProjectBackupRestore({
    runtime,
    bundleRoot,
    projectRoot: targetRoot,
    proposalId: proposal.proposalId,
  });
  expect(repeated.taskIds).toEqual(result.taskIds);
});
