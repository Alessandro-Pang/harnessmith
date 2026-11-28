import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { initTask } from '../commands/task/task.js';
import { exportProjectBackup } from '../lib/backup/bundle/backup-export.js';
import {
  applyProjectBackupRestore,
  planProjectBackupRestore,
} from '../lib/backup/restore/backup-restore.js';
import { hasCompletedTransfer } from '../lib/backup/restore/restore-journal.js';
import { resolveMemoryRoot } from '../lib/memory/core/memory-path.js';
import { ensureProjectBinding } from '../lib/memory/project/project-binding.js';
import { storePath } from '../lib/memory/project/project-registry-files.js';
import { harnessRuntime } from './helpers/harness.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function memoryDocument(title: string): string {
  return `---
title: ${title}
description: ${title} validates restore journal behavior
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

Journal content.
`;
}

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'harnessmith-backup-journal-'));
  roots.push(root);
  const runtime = harnessRuntime(root);
  const projectRoot = join(root, 'source');
  mkdirSync(projectRoot, { recursive: true });
  initTask(runtime, {
    project: projectRoot,
    id: 'source-task',
    objective: 'Restore with a journal',
    acceptance: ['Restore exactly once'],
    nextAction: 'Verify the journal',
  });
  const memoryRoot = resolveMemoryRoot(runtime, projectRoot);
  mkdirSync(join(memoryRoot, 'distilled'), { recursive: true });
  writeFileSync(join(memoryRoot, 'distilled', 'example.md'), memoryDocument('Example finding'));
  return { root, runtime, projectRoot };
}

test('restore journal enforces identity, source freshness, and safe entries', () => {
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
  if (!taskId) throw new Error('Expected transferred Task');
  const journalPath = join(
    runtime.stateRoot,
    'project-backup',
    'restores',
    `${createHash('sha256').update(proposal.proposalId).digest('hex')}.json`,
  );
  const validJournal = readFileSync(journalPath, 'utf8');
  expect(hasCompletedTransfer(runtime.stateRoot, proposal, taskId)).toBe(true);

  const otherBundle = join(root, 'other-bundle');
  const sourceExample = join(resolveMemoryRoot(runtime, projectRoot), 'distilled', 'example.md');
  writeFileSync(
    sourceExample,
    readFileSync(sourceExample, 'utf8').replace('Example finding', 'Changed finding'),
  );
  exportProjectBackup({ runtime, projectRoot, output: otherBundle });
  const otherProposal = planProjectBackupRestore({
    runtime,
    bundleRoot: otherBundle,
    projectRoot: targetRoot,
  });
  expect(hasCompletedTransfer(runtime.stateRoot, otherProposal, taskId)).toBe(false);

  const journal = JSON.parse(validJournal) as Record<string, unknown>;
  writeFileSync(
    journalPath,
    JSON.stringify({
      ...journal,
      sourceDigest: 'sha256:0000000000000000000000000000000000000000000000000000000000000000',
    }),
  );
  expect(() => hasCompletedTransfer(runtime.stateRoot, proposal, taskId)).toThrow(
    /journal identity does not match/i,
  );

  writeFileSync(journalPath, JSON.stringify({ ...journal, taskIds: null }));
  expect(() => hasCompletedTransfer(runtime.stateRoot, proposal, taskId)).toThrow(
    /task identities/i,
  );

  writeFileSync(journalPath, validJournal);
  if (process.platform !== 'win32') {
    const linked = join(runtime.stateRoot, 'project-backup', 'restores', '000-linked.json');
    symlinkSync(journalPath, linked);
    expect(() => hasCompletedTransfer(runtime.stateRoot, proposal, taskId)).toThrow(
      /invalid restore journal entry/i,
    );
  }

  writeFileSync(journalPath, validJournal);
  expect(hasCompletedTransfer(join(root, 'fresh-state'), proposal, taskId)).toBe(false);
});

test('restore journal rejects a non-directory journal root and store identity drift', () => {
  const { root, runtime, projectRoot } = fixture();
  const stateRoot = runtime.stateRoot;
  const binding = ensureProjectBinding({ stateRoot, projectRoot, remoteUrls: [] });
  const validStore = readFileSync(storePath(stateRoot), 'utf8');
  writeFileSync(
    storePath(stateRoot),
    JSON.stringify({
      schemaVersion: 1,
      storeId: 'store_00000000-0000-4000-8000-000000000000',
      createdAt: new Date().toISOString(),
    }),
  );
  expect(() => ensureProjectBinding({ stateRoot, projectRoot, remoteUrls: [] })).toThrow(
    /do not match/i,
  );
  writeFileSync(storePath(stateRoot), validStore);

  const journalRoot = join(stateRoot, 'project-backup', 'restores');
  mkdirSync(join(stateRoot, 'project-backup'), { recursive: true });
  exportProjectBackup({ runtime, projectRoot, output: join(root, 'bundle') });
  const proposal = planProjectBackupRestore({
    runtime,
    bundleRoot: join(root, 'bundle'),
    projectRoot,
  });
  const taskId = 'transfer-placeholder';
  writeFileSync(journalRoot, 'not a directory');
  expect(() => hasCompletedTransfer(stateRoot, proposal, taskId)).toThrow(
    /invalid restore journal directory/i,
  );
  expect(binding.projectId).toMatch(/^prj_/);
});
