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
import { afterEach, expect, test } from 'vitest';
import { initTask } from '../commands/task/task.js';
import { initializeCentralStore, projectMemoryStoreRoot } from '../lib/memory/central-store.js';
import {
  backupRegistryRoot,
  bindingPath,
  readProjectBinding,
} from '../lib/memory/project-registry-files.js';
import { initializeProjectMemory } from '../lib/project/project-memory.js';
import { readMigrationJournal } from '../lib/project/project-memory-journal.js';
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
  const root = mkdtempSync(join(tmpdir(), 'harnessmith-migration-branches-'));
  roots.push(root);
  const runtime = harnessRuntime(root);
  const projectRoot = join(root, 'checkout');
  mkdirSync(projectRoot, { recursive: true });
  initializeProjectMemory(runtime, projectRoot);
  initTask(runtime, {
    project: projectRoot,
    id: 'branch-task',
    objective: 'Cover recovery branches',
    acceptance: ['Fail closed on drift'],
    nextAction: 'Verify',
  });
  initializeCentralStore(runtime);
  const proposal = planProjectMemoryMigration(runtime, projectRoot);
  return { root, runtime, projectRoot, proposal };
}

function crash(base: ReturnType<typeof fixture>, hook: string): void {
  const { root, runtime, projectRoot, proposal } = base;
  const exit = crashInChild(migrationCrashCode(), [root, proposal.proposalId, hook]);
  expect(exit).toBe(9);
  clearFixtureLocks(root, [
    join(projectRoot, '.agent-docs'),
    projectMemoryStoreRoot(runtime),
    backupRegistryRoot(runtime.stateRoot),
  ]);
}

function driftBinding(file: string): void {
  const binding = JSON.parse(readFileSync(file, 'utf8')) as { workspaceId: string };
  writeFileSync(
    file,
    `${JSON.stringify({ ...binding, workspaceId: 'ws_00000000-0000-4000-8000-011111100000' }, null, 2)}\n`,
  );
}

test('recovery re-stages from legacy when the staging tree was lost', () => {
  const base = fixture();
  const { runtime, projectRoot, proposal } = base;
  crash(base, 'beforeRename');
  rmSync(join(projectMemoryStoreRoot(runtime), '.staging'), { recursive: true, force: true });

  expect(applyProjectMemoryMigration(runtime, projectRoot, proposal.proposalId)).toMatchObject({
    action: 'migrated',
  });
  expect(existsSync(join(proposal.targetMemoryRoot, 'working', 'branch-task', 'task.json'))).toBe(
    true,
  );
  expect(readMigrationJournal(runtime, proposal.proposalId)?.status).toBe('complete');
});

test('recovery fails closed when staging is lost and legacy drifted', () => {
  const base = fixture();
  const { runtime, projectRoot, proposal } = base;
  crash(base, 'beforeRename');
  rmSync(join(projectMemoryStoreRoot(runtime), '.staging'), { recursive: true, force: true });
  writeFileSync(join(projectRoot, '.agent-docs', 'drift.txt'), 'Legacy drift.\n');

  expect(() => applyProjectMemoryMigration(runtime, projectRoot, proposal.proposalId)).toThrow(
    /snapshot is lost|changed/i,
  );
  expect(existsSync(proposal.targetMemoryRoot)).toBe(false);
  expect(readMigrationJournal(runtime, proposal.proposalId)?.status).toBe('failed');
  expect(readFileSync(join(projectRoot, '.agent-docs', 'drift.txt'), 'utf8')).toBe(
    'Legacy drift.\n',
  );
});

test('recovery rejects a lost store manifest', () => {
  const base = fixture();
  const { runtime, projectRoot, proposal } = base;
  crash(base, 'beforeBinding');
  rmSync(join(projectMemoryStoreRoot(runtime), '.harnessmith-store.json'), { force: true });

  expect(() => applyProjectMemoryMigration(runtime, projectRoot, proposal.proposalId)).toThrow(
    /store identity/i,
  );
  expect(existsSync(proposal.targetMemoryRoot)).toBe(true);
});

test('recovery and plan reject a binding that matches neither preimage nor target', () => {
  const base = fixture();
  const { runtime, projectRoot, proposal } = base;
  crash(base, 'beforeBinding');
  driftBinding(bindingPath(runtime.stateRoot, projectRoot));

  expect(() => applyProjectMemoryMigration(runtime, projectRoot, proposal.proposalId)).toThrow(
    /does not match the current binding/i,
  );
  expect(() => planProjectMemoryMigration(runtime, projectRoot)).toThrow(
    /does not match the current binding/i,
  );
  expect(existsSync(proposal.targetMemoryRoot)).toBe(true);
});

test('recovery refuses to republish when central vanished after binding publication', () => {
  const base = fixture();
  const { runtime, projectRoot, proposal } = base;
  crash(base, 'afterBinding');
  rmSync(proposal.targetMemoryRoot, { recursive: true, force: true });

  expect(() => applyProjectMemoryMigration(runtime, projectRoot, proposal.proposalId)).toThrow(
    /missing after binding publication/i,
  );
  expect(existsSync(proposal.targetMemoryRoot)).toBe(false);
  expect(readProjectBinding(runtime.stateRoot, projectRoot)?.memoryLayout).toBe('central');
  expect(readMigrationJournal(runtime, proposal.proposalId)?.status).toBe('pending');
});

test('recovery rejects a project record with a foreign identity', () => {
  const base = fixture();
  const { runtime, projectRoot, proposal } = base;
  crash(base, 'beforeRecord');
  writeFileSync(
    join(proposal.targetMemoryRoot, '..', 'project.json'),
    `${JSON.stringify(
      {
        schemaVersion: 1,
        projectId: 'prj_00000000-0000-4000-8000-011111100000',
        displayName: 'foreign',
        remoteAliases: [],
      },
      null,
      2,
    )}\n`,
  );

  expect(() => applyProjectMemoryMigration(runtime, projectRoot, proposal.proposalId)).toThrow(
    /record identity/i,
  );
  expect(readProjectBinding(runtime.stateRoot, projectRoot)?.memoryLayout).not.toBe('central');
});

test('a complete journal with a missing project record refuses idempotent replay', () => {
  const base = fixture();
  const { runtime, projectRoot, proposal } = base;
  applyProjectMemoryMigration(runtime, projectRoot, proposal.proposalId);
  rmSync(join(proposal.targetMemoryRoot, '..', 'project.json'), { force: true });

  expect(() => applyProjectMemoryMigration(runtime, projectRoot, proposal.proposalId)).toThrow(
    /incomplete|missing/i,
  );
  expect(existsSync(proposal.targetMemoryRoot)).toBe(true);
});

test('rollback of a published pending migration restores the preimage binding', () => {
  const base = fixture();
  const { runtime, projectRoot, proposal } = base;
  crash(base, 'afterBinding');
  expect(readProjectBinding(runtime.stateRoot, projectRoot)?.memoryLayout).toBe('central');
  const legacyLedger = join(projectRoot, '.agent-docs', 'working', 'branch-task', 'task.json');
  const before = readFileSync(legacyLedger, 'utf8');

  expect(rollbackProjectMemoryMigration(runtime, projectRoot, proposal.proposalId)).toMatchObject({
    action: 'rolled-back',
  });
  expect(existsSync(proposal.targetMemoryRoot)).toBe(false);
  expect(readProjectBinding(runtime.stateRoot, projectRoot)?.memoryLayout).not.toBe('central');
  expect(readFileSync(legacyLedger, 'utf8')).toBe(before);
  expect(readMigrationJournal(runtime, proposal.proposalId)?.status).toBe('rolled-back');
});

test('rollback of a published pending migration conflicts on central drift', () => {
  const base = fixture();
  const { runtime, projectRoot, proposal } = base;
  crash(base, 'afterBinding');
  writeFileSync(join(proposal.targetMemoryRoot, 'drift.txt'), 'Central drift.\n');

  expect(() => rollbackProjectMemoryMigration(runtime, projectRoot, proposal.proposalId)).toThrow(
    /changed|conflict/i,
  );
  expect(existsSync(join(proposal.targetMemoryRoot, 'drift.txt'))).toBe(true);
  expect(readProjectBinding(runtime.stateRoot, projectRoot)?.memoryLayout).toBe('central');
});

test('rollback of a published pending migration refuses a missing legacy tree', () => {
  const base = fixture();
  const { root, runtime, projectRoot, proposal } = base;
  crash(base, 'afterBinding');
  renameSync(join(projectRoot, '.agent-docs'), join(root, 'legacy-away'));

  expect(() => rollbackProjectMemoryMigration(runtime, projectRoot, proposal.proposalId)).toThrow(
    /legacy/i,
  );
  expect(existsSync(proposal.targetMemoryRoot)).toBe(true);
  expect(readProjectBinding(runtime.stateRoot, projectRoot)?.memoryLayout).toBe('central');
});

test('rollback refuses a journal that is already rolled back', () => {
  const base = fixture();
  const { runtime, projectRoot, proposal } = base;
  crash(base, 'beforeBinding');
  rollbackProjectMemoryMigration(runtime, projectRoot, proposal.proposalId);

  expect(() => rollbackProjectMemoryMigration(runtime, projectRoot, proposal.proposalId)).toThrow(
    /does not match the active project/i,
  );
});
