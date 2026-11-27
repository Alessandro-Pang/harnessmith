import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { initTask } from '../commands/task/task.js';
import { initializeCentralStore, projectMemoryStoreRoot } from '../lib/memory/central-store.js';
import { resolveProjectMemoryContext } from '../lib/memory/project-memory-context.js';
import { backupRegistryRoot, readProjectBinding } from '../lib/memory/project-registry-files.js';
import { initializeProjectMemory } from '../lib/project/project-memory.js';
import {
  migrationJournalPath,
  readMigrationJournal,
} from '../lib/project/project-memory-journal.js';
import {
  applyProjectMemoryMigration,
  planProjectMemoryMigration,
  rollbackProjectMemoryMigration,
} from '../lib/project/project-memory-migration.js';
import { clearFixtureLocks, crashInChild, migrationCrashCode } from './helpers/crash-recovery.js';
import { harnessRuntime } from './helpers/harness.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'harnessmith-migration-crash-'));
  roots.push(root);
  const runtime = harnessRuntime(root);
  const projectRoot = join(root, 'checkout');
  mkdirSync(projectRoot, { recursive: true });
  initializeProjectMemory(runtime, projectRoot);
  initTask(runtime, {
    project: projectRoot,
    id: 'crash-task',
    objective: 'Survive a hard migration crash',
    acceptance: ['Recover deterministically'],
    nextAction: 'Verify recovery',
  });
  initializeCentralStore(runtime);
  const proposal = planProjectMemoryMigration(runtime, projectRoot);
  return { root, runtime, projectRoot, proposal };
}

function crash(
  root: string,
  proposalId: string,
  hook: string,
  runtime: ReturnType<typeof harnessRuntime>,
  projectRoot: string,
) {
  const exit = crashInChild(migrationCrashCode(), [root, proposalId, hook]);
  expect(exit).toBe(9);
  clearFixtureLocks(root, [
    join(projectRoot, '.agent-docs'),
    projectMemoryStoreRoot(runtime),
    backupRegistryRoot(runtime.stateRoot),
  ]);
}

function migratedTaskExists(targetMemoryRoot: string): boolean {
  return existsSync(join(targetMemoryRoot, 'working', 'crash-task', 'task.json'));
}

test('apply recovers a real crash between target rename and project record', () => {
  const { root, runtime, projectRoot, proposal } = fixture();
  crash(root, proposal.proposalId, 'beforeRecord', runtime, projectRoot);
  expect(existsSync(proposal.targetMemoryRoot)).toBe(true);
  expect(existsSync(join(proposal.targetMemoryRoot, '..', 'project.json'))).toBe(false);
  expect(readProjectBinding(runtime.stateRoot, projectRoot)?.memoryLayout).not.toBe('central');

  const replanned = planProjectMemoryMigration(runtime, projectRoot);
  expect(replanned.proposalId).toBe(proposal.proposalId);
  const result = applyProjectMemoryMigration(runtime, projectRoot, proposal.proposalId);
  expect(result).toMatchObject({ action: 'migrated', proposalId: proposal.proposalId });
  expect(readProjectBinding(runtime.stateRoot, projectRoot)?.memoryLayout).toBe('central');
  expect(migratedTaskExists(proposal.targetMemoryRoot)).toBe(true);
  expect(readMigrationJournal(runtime, proposal.proposalId)?.status).toBe('complete');
});

test('apply recovers a real crash between project record and binding publication', () => {
  const { root, runtime, projectRoot, proposal } = fixture();
  crash(root, proposal.proposalId, 'beforeBinding', runtime, projectRoot);
  expect(existsSync(proposal.targetMemoryRoot)).toBe(true);
  expect(readProjectBinding(runtime.stateRoot, projectRoot)?.memoryLayout).not.toBe('central');

  const result = applyProjectMemoryMigration(runtime, projectRoot, proposal.proposalId);
  expect(result).toMatchObject({ action: 'migrated' });
  expect(readProjectBinding(runtime.stateRoot, projectRoot)?.memoryLayout).toBe('central');
  expect(resolveProjectMemoryContext(runtime, projectRoot).resolution).toBe('bound');
  expect(readMigrationJournal(runtime, proposal.proposalId)?.status).toBe('complete');
});

test('apply completes a real crash after binding publication', () => {
  const { root, runtime, projectRoot, proposal } = fixture();
  crash(root, proposal.proposalId, 'afterBinding', runtime, projectRoot);
  expect(readProjectBinding(runtime.stateRoot, projectRoot)?.memoryLayout).toBe('central');
  expect(readMigrationJournal(runtime, proposal.proposalId)?.status).toBe('pending');

  const result = applyProjectMemoryMigration(runtime, projectRoot, proposal.proposalId);
  expect(result).toMatchObject({ action: 'migrated' });
  expect(readMigrationJournal(runtime, proposal.proposalId)?.status).toBe('complete');
  expect(migratedTaskExists(proposal.targetMemoryRoot)).toBe(true);
});

test('rollback quarantines a pending crashed target and keeps legacy intact', () => {
  const { root, runtime, projectRoot, proposal } = fixture();
  crash(root, proposal.proposalId, 'beforeBinding', runtime, projectRoot);
  const legacyLedger = join(projectRoot, '.agent-docs', 'working', 'crash-task', 'task.json');
  const before = readFileSync(legacyLedger, 'utf8');

  const result = rollbackProjectMemoryMigration(runtime, projectRoot, proposal.proposalId);
  expect(result).toMatchObject({ action: 'rolled-back' });
  expect(existsSync(proposal.targetMemoryRoot)).toBe(false);
  expect(readProjectBinding(runtime.stateRoot, projectRoot)?.memoryLayout).not.toBe('central');
  expect(readFileSync(legacyLedger, 'utf8')).toBe(before);
  expect(readMigrationJournal(runtime, proposal.proposalId)?.status).toBe('rolled-back');

  const fresh = planProjectMemoryMigration(runtime, projectRoot);
  expect(fresh.proposalId).toBe(proposal.proposalId);
  expect(applyProjectMemoryMigration(runtime, projectRoot, fresh.proposalId)).toMatchObject({
    action: 'migrated',
  });
});

test('a tampered pending journal is rejected without touching the target', () => {
  const { root, runtime, projectRoot, proposal } = fixture();
  crash(root, proposal.proposalId, 'beforeBinding', runtime, projectRoot);
  const journalFile = migrationJournalPath(runtime, proposal.proposalId);
  const journal = JSON.parse(readFileSync(journalFile, 'utf8')) as { appliedDigest: string };
  writeFileSync(
    journalFile,
    `${JSON.stringify({ ...journal, appliedDigest: 'f'.repeat(64) }, null, 2)}\n`,
  );

  expect(() => applyProjectMemoryMigration(runtime, projectRoot, proposal.proposalId)).toThrow(
    /journal|identity/i,
  );
  expect(existsSync(proposal.targetMemoryRoot)).toBe(true);
  expect(readProjectBinding(runtime.stateRoot, projectRoot)?.memoryLayout).not.toBe('central');
});

test('recovery quarantines a pending target whose content drifted after the crash', () => {
  const { root, runtime, projectRoot, proposal } = fixture();
  crash(root, proposal.proposalId, 'beforeBinding', runtime, projectRoot);
  writeFileSync(join(proposal.targetMemoryRoot, 'drift.txt'), 'Drift after crash.\n');

  expect(() => applyProjectMemoryMigration(runtime, projectRoot, proposal.proposalId)).toThrow(
    /quarantin/i,
  );
  expect(existsSync(proposal.targetMemoryRoot)).toBe(false);
  expect(readProjectBinding(runtime.stateRoot, projectRoot)?.memoryLayout).not.toBe('central');
  const journal = readMigrationJournal(runtime, proposal.proposalId);
  expect(journal?.status).toBe('failed');
  expect(existsSync(join(String(journal?.recoveryPath), 'agent-docs', 'drift.txt'))).toBe(true);
});

test('recovery completes from staged bytes when legacy drifted after a pre-rename crash', () => {
  const { root, runtime, projectRoot, proposal } = fixture();
  crash(root, proposal.proposalId, 'beforeRename', runtime, projectRoot);
  expect(existsSync(proposal.targetMemoryRoot)).toBe(false);
  writeFileSync(join(projectRoot, '.agent-docs', 'drift.txt'), 'Legacy drift after crash.\n');

  const result = applyProjectMemoryMigration(runtime, projectRoot, proposal.proposalId);
  expect(result).toMatchObject({ action: 'migrated' });
  expect(migratedTaskExists(proposal.targetMemoryRoot)).toBe(true);
  expect(existsSync(join(proposal.targetMemoryRoot, 'drift.txt'))).toBe(false);
  expect(readProjectBinding(runtime.stateRoot, projectRoot)?.memoryLayout).toBe('central');
});

test('rollback discards a pre-rename pending attempt without touching drifted legacy', () => {
  const { root, runtime, projectRoot, proposal } = fixture();
  crash(root, proposal.proposalId, 'beforeRename', runtime, projectRoot);
  const drift = join(projectRoot, '.agent-docs', 'drift.txt');
  writeFileSync(drift, 'Legacy drift after crash.\n');

  const result = rollbackProjectMemoryMigration(runtime, projectRoot, proposal.proposalId);
  expect(result).toMatchObject({ action: 'rolled-back' });
  expect(readFileSync(drift, 'utf8')).toBe('Legacy drift after crash.\n');
  expect(readProjectBinding(runtime.stateRoot, projectRoot)?.memoryLayout).not.toBe('central');
  expect(readMigrationJournal(runtime, proposal.proposalId)?.status).toBe('rolled-back');
  const fresh = planProjectMemoryMigration(runtime, projectRoot);
  expect(fresh.proposalId).not.toBe(proposal.proposalId);
});
