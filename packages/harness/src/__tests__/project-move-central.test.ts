import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { initTask } from '../commands/task/task.js';
import { initializeCentralStore } from '../lib/memory/central-store.js';
import { resolveProjectMemoryContext } from '../lib/memory/project-memory-context.js';
import {
  backupRegistryRoot,
  bindingPath,
  readProjectBinding,
} from '../lib/memory/project-registry-files.js';
import { initializeProjectMemory } from '../lib/project/project-memory.js';
import {
  applyProjectMemoryMigration,
  planProjectMemoryMigration,
} from '../lib/project/project-memory-migration.js';
import { applyProjectMove, planProjectMove } from '../lib/project/project-move.js';
import { clearFixtureLocks, crashInChild, moveCrashCode } from './helpers/crash-recovery.js';
import { harnessRuntime } from './helpers/harness.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function centralMoveFixture() {
  const root = mkdtempSync(join(tmpdir(), 'harnessmith-central-move-tx-'));
  roots.push(root);
  const runtime = harnessRuntime(root);
  const oldRoot = join(root, 'old-checkout');
  const newRoot = join(root, 'new-checkout');
  mkdirSync(oldRoot, { recursive: true });
  mkdirSync(newRoot, { recursive: true });
  initTask(runtime, {
    project: oldRoot,
    id: 'move-task',
    objective: 'Move central Tasks atomically',
    acceptance: ['Reverify after move'],
    nextAction: 'Reverify',
  });
  initializeCentralStore(runtime);
  const migration = planProjectMemoryMigration(runtime, oldRoot);
  applyProjectMemoryMigration(runtime, oldRoot, migration.proposalId);
  const centralRoot = resolveProjectMemoryContext(runtime, oldRoot).memoryRoot;
  const proposal = planProjectMove(runtime, oldRoot, newRoot);
  return { root, runtime, oldRoot, newRoot, centralRoot, proposal };
}

function crashMove(fixture: ReturnType<typeof centralMoveFixture>, hook: string): void {
  const { root, runtime, oldRoot, newRoot, centralRoot, proposal } = fixture;
  const exit = crashInChild(moveCrashCode(), [root, oldRoot, newRoot, proposal.proposalId, hook]);
  expect(exit).toBe(9);
  clearFixtureLocks(root, [oldRoot, newRoot, centralRoot, backupRegistryRoot(runtime.stateRoot)]);
}

function readTask(centralRoot: string, id: string) {
  return JSON.parse(readFileSync(join(centralRoot, 'working', id, 'task.json'), 'utf8')) as {
    schemaVersion: number;
    projectRoot: string;
    updated: string;
    acceptance: Array<{
      status: string;
      evidence: Array<{ cwd?: string; recordedAt?: string }>;
    }>;
  };
}

test('central move restores the Task preimage when binding publication fails', () => {
  const fixture = centralMoveFixture();
  const { runtime, oldRoot, newRoot, centralRoot, proposal } = fixture;
  const before = readFileSync(join(centralRoot, 'working', 'move-task', 'task.json'), 'utf8');

  expect(() =>
    applyProjectMove(runtime, oldRoot, newRoot, proposal.proposalId, {
      beforeRebase: () => {
        mkdirSync(bindingPath(runtime.stateRoot, newRoot), { recursive: true });
      },
    }),
  ).toThrow();
  expect(readFileSync(join(centralRoot, 'working', 'move-task', 'task.json'), 'utf8')).toBe(before);
  expect(readProjectBinding(runtime.stateRoot, oldRoot)?.projectRoot).toBe(oldRoot);

  rmSync(bindingPath(runtime.stateRoot, newRoot), { recursive: true, force: true });
  expect(readProjectBinding(runtime.stateRoot, newRoot)).toBeUndefined();
  expect(applyProjectMove(runtime, oldRoot, newRoot, proposal.proposalId)).toMatchObject({
    action: 'moved',
  });
  expect(readTask(centralRoot, 'move-task').projectRoot).toBe(newRoot);
});

test('central move recovers a hard crash between Task rebase and binding publication', () => {
  const fixture = centralMoveFixture();
  const { runtime, oldRoot, newRoot, centralRoot, proposal } = fixture;
  crashMove(fixture, 'beforeBindingPublish');
  expect(readTask(centralRoot, 'move-task').projectRoot).toBe(newRoot);
  expect(readProjectBinding(runtime.stateRoot, oldRoot)).toBeDefined();
  expect(readProjectBinding(runtime.stateRoot, newRoot)).toBeUndefined();

  expect(applyProjectMove(runtime, oldRoot, newRoot, proposal.proposalId)).toMatchObject({
    action: 'moved',
  });
  expect(readProjectBinding(runtime.stateRoot, oldRoot)).toBeUndefined();
  expect(readProjectBinding(runtime.stateRoot, newRoot)?.memoryLayout).toBe('central');
  expect(readTask(centralRoot, 'move-task').projectRoot).toBe(newRoot);
});

test('central move recovers a hard crash that left dual bindings', () => {
  const fixture = centralMoveFixture();
  const { runtime, oldRoot, newRoot, centralRoot, proposal } = fixture;
  crashMove(fixture, 'afterBindingPublish');
  expect(readProjectBinding(runtime.stateRoot, oldRoot)).toBeDefined();
  expect(readProjectBinding(runtime.stateRoot, newRoot)).toBeDefined();

  expect(applyProjectMove(runtime, oldRoot, newRoot, proposal.proposalId)).toMatchObject({
    action: 'moved',
  });
  expect(readProjectBinding(runtime.stateRoot, oldRoot)).toBeUndefined();
  expect(readProjectBinding(runtime.stateRoot, newRoot)?.projectRoot).toBe(newRoot);
  expect(readTask(centralRoot, 'move-task').projectRoot).toBe(newRoot);
  expect(resolveProjectMemoryContext(runtime, newRoot).resolution).toBe('bound');
});

test('central move preserves Tasks owned by other checkouts byte for byte', () => {
  const fixture = centralMoveFixture();
  const { root, runtime, oldRoot, newRoot, centralRoot } = fixture;
  const otherRoot = join(root, 'other-checkout');
  mkdirSync(otherRoot, { recursive: true });
  initTask(runtime, {
    project: otherRoot,
    id: 'foreign-task',
    objective: 'Another checkout keeps its Task',
    acceptance: ['Stay untouched'],
    nextAction: 'Continue elsewhere',
  });
  const foreignSource = join(otherRoot, '.agent-docs', 'working', 'foreign-task', 'task.json');
  const foreignTarget = join(centralRoot, 'working', 'foreign-task', 'task.json');
  mkdirSync(join(centralRoot, 'working', 'foreign-task'), { recursive: true });
  writeFileSync(foreignTarget, readFileSync(foreignSource));
  const before = readFileSync(foreignTarget, 'utf8');
  const fresh = planProjectMove(runtime, oldRoot, newRoot);

  expect(applyProjectMove(runtime, oldRoot, newRoot, fresh.proposalId)).toMatchObject({
    action: 'moved',
  });
  expect(readFileSync(foreignTarget, 'utf8')).toBe(before);
  expect(readTask(centralRoot, 'move-task').projectRoot).toBe(newRoot);
});

test('central move freezes legacy Task evidence through normalization before rebasing', () => {
  const root = mkdtempSync(join(tmpdir(), 'harnessmith-central-move-v1-'));
  roots.push(root);
  const runtime = harnessRuntime(root);
  const oldRoot = join(root, 'old-checkout');
  const newRoot = join(root, 'new-checkout');
  mkdirSync(oldRoot, { recursive: true });
  mkdirSync(newRoot, { recursive: true });
  initializeProjectMemory(runtime, oldRoot);
  const updated = '2026-11-01T00:00:00.000Z';
  const taskDirectory = join(oldRoot, '.agent-docs', 'working', 'legacy-task');
  mkdirSync(taskDirectory, { recursive: true });
  writeFileSync(
    join(taskDirectory, 'task.json'),
    `${JSON.stringify(
      {
        schemaVersion: 1,
        id: 'legacy-task',
        objective: 'Legacy evidence must keep its original cwd and time',
        status: 'in_progress',
        created: updated,
        updated,
        projectRoot: oldRoot,
        nextAction: 'Reverify',
        baseline: { branch: null, head: null, dirty: false },
        acceptance: [
          {
            id: 'criterion-1',
            description: 'Legacy proof',
            status: 'passed',
            evidence: ['proof.txt'],
          },
        ],
        checkpoints: [{ time: updated, summary: 'Started', evidence: ['note'] }],
      },
      null,
      2,
    )}\n`,
  );
  initializeCentralStore(runtime);
  const migration = planProjectMemoryMigration(runtime, oldRoot);
  applyProjectMemoryMigration(runtime, oldRoot, migration.proposalId);
  const centralRoot = resolveProjectMemoryContext(runtime, oldRoot).memoryRoot;
  const proposal = planProjectMove(runtime, oldRoot, newRoot);

  expect(applyProjectMove(runtime, oldRoot, newRoot, proposal.proposalId)).toMatchObject({
    action: 'moved',
  });
  const task = readTask(centralRoot, 'legacy-task');
  expect(task.schemaVersion).toBe(3);
  expect(task.projectRoot).toBe(newRoot);
  expect(task.acceptance[0]?.status).toBe('inconclusive');
  expect(task.acceptance[0]?.evidence[0]?.cwd).toBe(oldRoot);
  expect(task.acceptance[0]?.evidence[0]?.recordedAt).toBe(updated);
  expect(existsSync(join(centralRoot, 'working', 'legacy-task', 'task.json'))).toBe(true);
});
