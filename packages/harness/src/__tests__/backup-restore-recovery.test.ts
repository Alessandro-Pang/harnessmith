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
import { exportProjectBackup } from '../lib/backup/bundle/backup-export.js';
import {
  applyProjectBackupRestore,
  planProjectBackupRestore,
} from '../lib/backup/restore/backup-restore.js';
import {
  hasCompletedTransfer,
  writePendingRestore,
} from '../lib/backup/restore/restore-journal.js';
import { armSyncTestFault, clearSyncTestFaults } from '../lib/backup/sync/sync-test-faults.js';
import { calendarDate } from '../lib/filesystem/calendar-date.js';
import { removeCoreReference } from '../lib/memory/core/memory-core.js';
import { resolveMemoryRoot } from '../lib/memory/core/memory-path.js';
import { initializeProjectMemory } from '../lib/project/project-memory.js';
import { harnessRuntime } from './helpers/harness.js';

const roots: string[] = [];
afterEach(() => {
  clearSyncTestFaults();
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
  const memoryRoot = resolveMemoryRoot(runtime, projectRoot);
  mkdirSync(join(memoryRoot, 'distilled'), { recursive: true });
  writeFileSync(join(memoryRoot, 'distilled', 'example.md'), memoryDocument('Example finding'));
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

/** Task ledgers owned by the target checkout (a shared central root may hold others). */
function targetTaskFiles(targetRoot: string, runtime: ReturnType<typeof harnessRuntime>): string[] {
  const working = join(resolveMemoryRoot(runtime, targetRoot), 'working');
  return readdirSync(working, { recursive: true })
    .map(String)
    .filter((path) => path.endsWith('task.json'))
    .filter((path) => {
      const ledger = JSON.parse(readFileSync(join(working, path), 'utf8')) as {
        projectRoot?: string;
      };
      return ledger.projectRoot === targetRoot;
    });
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
  initializeProjectMemory(runtime, targetRoot, {
    projectId: manifest.project.projectId,
    identityHint: manifest.project,
  });
  const proposal = planProjectBackupRestore({ runtime, bundleRoot, projectRoot: targetRoot });
  return { targetRoot, proposal };
}

function breakFinalization(): void {
  armSyncTestFault('write-restore-completion');
}

function removeRestoredDocument(
  targetRoot: string,
  runtime: ReturnType<typeof harnessRuntime>,
): string {
  const memoryRoot = resolveMemoryRoot(runtime, targetRoot);
  const document = join(memoryRoot, 'distilled', 'example.md');
  rmSync(document);
  const corePath = join(memoryRoot, 'core.md');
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
  const { targetRoot, proposal } = preparedTarget(root, runtime, bundleRoot);
  const targetMemoryRoot = resolveMemoryRoot(runtime, targetRoot);

  breakFinalization();
  expect(() =>
    applyProjectBackupRestore({
      runtime,
      bundleRoot,
      projectRoot: targetRoot,
      proposalId: proposal.proposalId,
    }),
  ).toThrow(/finalization failed/i);
  clearSyncTestFaults();

  const pending = JSON.parse(
    readFileSync(journalPath(runtime.stateRoot, proposal.proposalId), 'utf8'),
  );
  expect(pending.phase).toBe('pending');
  expect(pending.bundleDigest).toBe(proposal.bundleDigest);
  expect(pending.targetProjectRoot).toBe(targetRoot);
  expect(Array.isArray(pending.taskIds)).toBe(true);
  expect(pending.taskIds.length).toBe(1);

  const taskFilesBefore = targetTaskFiles(targetRoot, runtime);
  expect(taskFilesBefore).toHaveLength(1);
  const documentBefore = readFileSync(join(targetMemoryRoot, 'distilled', 'example.md'), 'utf8');

  const result = applyProjectBackupRestore({
    runtime,
    bundleRoot,
    projectRoot: targetRoot,
    proposalId: proposal.proposalId,
  });
  expect(result.taskIds).toEqual(pending.taskIds);
  expect(result.projectId).toBe(proposal.sourceProjectId);
  const taskFilesAfter = targetTaskFiles(targetRoot, runtime);
  expect(taskFilesAfter).toEqual(taskFilesBefore);
  expect(readFileSync(join(targetMemoryRoot, 'distilled', 'example.md'), 'utf8')).toBe(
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
  const { targetRoot, proposal } = preparedTarget(root, runtime, bundleRoot);
  const targetMemoryRoot = resolveMemoryRoot(runtime, targetRoot);
  breakFinalization();
  expect(() =>
    applyProjectBackupRestore({
      runtime,
      bundleRoot,
      projectRoot: targetRoot,
      proposalId: proposal.proposalId,
    }),
  ).toThrow(/finalization failed/i);
  clearSyncTestFaults();

  writeFileSync(
    join(resolveMemoryRoot(runtime, projectRoot), 'distilled', 'example.md'),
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
  expect(readFileSync(join(targetMemoryRoot, 'distilled', 'example.md'), 'utf8')).toContain(
    'Recoverable restore content.',
  );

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
  const { targetRoot, proposal } = preparedTarget(root, runtime, bundleRoot);
  breakFinalization();
  expect(() =>
    applyProjectBackupRestore({
      runtime,
      bundleRoot,
      projectRoot: targetRoot,
      proposalId: proposal.proposalId,
    }),
  ).toThrow(/finalization failed/i);
  clearSyncTestFaults();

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
  const taskFiles = targetTaskFiles(targetRoot, runtime);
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
  const taskFiles = targetTaskFiles(targetRoot, runtime);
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
  expect(existsSync(join(targetRoot, '.agent-docs'))).toBe(false);
  const journal = JSON.parse(
    readFileSync(journalPath(runtime.stateRoot, proposal.proposalId), 'utf8'),
  );
  expect(journal.phase).toBe('complete');
  expect(journal.taskIds).toEqual([]);
});

test('a journal missing required phase or targetMemoryRoot fields fails closed', () => {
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

  const withoutPhase = { ...journal };
  delete withoutPhase.phase;
  delete withoutPhase.startedAt;
  writeFileSync(path, JSON.stringify(withoutPhase));
  expect(() => hasCompletedTransfer(runtime.stateRoot, proposal, taskId)).toThrow(
    /Invalid restore journal phase/,
  );
  expect(() =>
    applyProjectBackupRestore({
      runtime,
      bundleRoot,
      projectRoot: targetRoot,
      proposalId: proposal.proposalId,
    }),
  ).toThrow(/Invalid restore journal phase/);

  const withoutTargetMemoryRoot = { ...journal };
  delete withoutTargetMemoryRoot.targetMemoryRoot;
  writeFileSync(path, JSON.stringify(withoutTargetMemoryRoot));
  expect(() => hasCompletedTransfer(runtime.stateRoot, proposal, taskId)).toThrow(
    /journal identity does not match/i,
  );
  expect(() =>
    applyProjectBackupRestore({
      runtime,
      bundleRoot,
      projectRoot: targetRoot,
      proposalId: proposal.proposalId,
    }),
  ).toThrow(/journal identity does not match/i);
});
