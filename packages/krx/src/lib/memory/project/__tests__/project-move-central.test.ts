import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import {
  clearFixtureLocks,
  crashInChild,
  moveCrashCode,
} from '../../../../__tests__/helpers/crash-recovery.js';
import { harnessRuntime } from '../../../../__tests__/helpers/harness.js';
import { resolveTaskRoot } from '../../../../__tests__/helpers/task-store.js';
import { initTask } from '../../../../commands/task/task.js';
import { initializeProjectMemory } from '../../../project/project-memory.js';
import { applyProjectMove, planProjectMove } from '../../../project/project-move.js';
import {
  createProjectProjection,
  projectProjectionStatus,
} from '../../../project/project-projection.js';
import { initializeTaskStoreSkeleton } from '../../../project/task-store-skeleton.js';
import { projectMemoryStoreRoot } from '../central-store.js';
import { resolveProjectMemoryContext } from '../project-memory-context.js';
import { backupRegistryRoot, bindingPath, readProjectBinding } from '../project-registry-files.js';
import { readProjectionRecord } from '../projection-record.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function centralMoveFixture() {
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-central-move-tx-'));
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
  const centralRoot = resolveTaskRoot(runtime, oldRoot);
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
  expect(readProjectBinding(runtime.stateRoot, newRoot)?.schemaVersion).toBe(2);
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

test('central move recovery fails closed when the store identity is lost', () => {
  const fixture = centralMoveFixture();
  const { runtime, oldRoot, newRoot, proposal } = fixture;
  crashMove(fixture, 'beforeBindingPublish');
  rmSync(join(projectMemoryStoreRoot(runtime), '.kyrbis-store.json'), { force: true });
  expect(() => applyProjectMove(runtime, oldRoot, newRoot, proposal.proposalId)).toThrow(
    /store identity/i,
  );
  // Recovery must never create a replacement store.
  expect(existsSync(join(projectMemoryStoreRoot(runtime), '.kyrbis-store.json'))).toBe(false);
  expect(readProjectBinding(runtime.stateRoot, oldRoot)).toBeDefined();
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
  const foreignSource = join(
    resolveTaskRoot(runtime, otherRoot),
    'working',
    'foreign-task',
    'task.json',
  );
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

test('central move migrates a valid projection to the new checkout', () => {
  const fixture = centralMoveFixture();
  const { runtime, oldRoot, newRoot } = fixture;
  const memoryRoot = resolveProjectMemoryContext(runtime, oldRoot).memoryRoot;
  expect(createProjectProjection(runtime, oldRoot)).toMatchObject({ action: 'created' });
  const proposal = planProjectMove(runtime, oldRoot, newRoot);
  expect(applyProjectMove(runtime, oldRoot, newRoot, proposal.proposalId)).toMatchObject({
    action: 'moved',
  });
  expect(existsSync(join(oldRoot, '.agent-docs'))).toBe(false);
  expect(readProjectionRecord(runtime.stateRoot, oldRoot)).toBeUndefined();
  expect(lstatSync(join(newRoot, '.agent-docs')).isSymbolicLink()).toBe(true);
  expect(projectProjectionStatus(runtime, newRoot)).toMatchObject({
    valid: true,
    targetPath: memoryRoot,
  });
});

test('central move keeps Task evidence bindings through normalization before rebasing', () => {
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-central-move-v3-'));
  roots.push(root);
  const runtime = harnessRuntime(root);
  const oldRoot = join(root, 'old-checkout');
  const newRoot = join(root, 'new-checkout');
  mkdirSync(oldRoot, { recursive: true });
  mkdirSync(newRoot, { recursive: true });
  initializeProjectMemory(runtime, oldRoot);
  const centralRoot = resolveTaskRoot(runtime, oldRoot);
  initializeTaskStoreSkeleton(runtime, oldRoot, centralRoot);
  const binding = readProjectBinding(runtime.stateRoot, oldRoot);
  if (!binding) throw new Error('Expected a project binding');
  const updated = '2026-11-01T00:00:00.000Z';
  const taskDirectory = join(centralRoot, 'working', 'evidence-task');
  mkdirSync(taskDirectory, { recursive: true });
  const evidence = {
    type: 'observation',
    producer: 'external',
    verificationPassed: false,
    taskId: 'evidence-task',
    criterionId: 'criterion-1',
    recordedAt: updated,
    cwd: oldRoot,
    workspaceId: binding.workspaceId,
    head: null,
    workspaceDigest: null,
    scopeDigests: [],
    tool: 'human',
    result: 'Reviewed the proof artifact',
  };
  writeFileSync(
    join(taskDirectory, 'task.json'),
    `${JSON.stringify(
      {
        schemaVersion: 4,
        id: 'evidence-task',
        objective: 'Evidence must keep its original cwd and time',
        status: 'in_progress',
        created: updated,
        updated,
        projectRoot: oldRoot,
        projectId: binding.projectId,
        workspaceId: binding.workspaceId,
        nextAction: 'Reverify',
        baseline: { branch: null, head: null, dirty: false },
        blockedBy: [],
        acceptance: [
          {
            id: 'criterion-1',
            description: 'Structured proof',
            status: 'passed',
            evidence: [evidence],
          },
        ],
        checkpoints: [
          {
            time: updated,
            summary: 'Started',
            evidence: [{ ...evidence, criterionId: null }],
          },
        ],
      },
      null,
      2,
    )}\n`,
  );
  const proposal = planProjectMove(runtime, oldRoot, newRoot);

  expect(applyProjectMove(runtime, oldRoot, newRoot, proposal.proposalId)).toMatchObject({
    action: 'moved',
  });
  const task = readTask(centralRoot, 'evidence-task');
  expect(task.schemaVersion).toBe(4);
  expect(task.projectRoot).toBe(newRoot);
  expect(task.acceptance[0]?.status).toBe('inconclusive');
  expect(task.acceptance[0]?.evidence[0]?.cwd).toBe(oldRoot);
  expect(task.acceptance[0]?.evidence[0]?.recordedAt).toBe(updated);
  expect(existsSync(join(centralRoot, 'working', 'evidence-task', 'task.json'))).toBe(true);
});

test('central move rejects a legacy v1 Task ledger instead of migrating it', () => {
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-central-move-v1-'));
  roots.push(root);
  const runtime = harnessRuntime(root);
  const oldRoot = join(root, 'old-checkout');
  const newRoot = join(root, 'new-checkout');
  mkdirSync(oldRoot, { recursive: true });
  mkdirSync(newRoot, { recursive: true });
  initializeProjectMemory(runtime, oldRoot);
  const centralRoot = resolveTaskRoot(runtime, oldRoot);
  initializeTaskStoreSkeleton(runtime, oldRoot, centralRoot);
  const updated = '2026-11-01T00:00:00.000Z';
  const taskDirectory = join(centralRoot, 'working', 'legacy-task');
  mkdirSync(taskDirectory, { recursive: true });
  writeFileSync(
    join(taskDirectory, 'task.json'),
    `${JSON.stringify(
      {
        schemaVersion: 1,
        id: 'legacy-task',
        objective: 'Legacy ledgers are rejected, not migrated',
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
  const ledgerPath = join(centralRoot, 'working', 'legacy-task', 'task.json');
  const before = readFileSync(ledgerPath, 'utf8');
  const proposal = planProjectMove(runtime, oldRoot, newRoot);

  expect(() => applyProjectMove(runtime, oldRoot, newRoot, proposal.proposalId)).toThrow(
    /Unsupported schema for Task ledger/,
  );
  expect(readFileSync(ledgerPath, 'utf8')).toBe(before);
  expect(readProjectBinding(runtime.stateRoot, oldRoot)?.projectRoot).toBe(oldRoot);
  expect(readProjectBinding(runtime.stateRoot, newRoot)).toBeUndefined();
});
