import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { centralProjectFixture } from '../../../../__tests__/helpers/central-project-memory.js';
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
import { readMoveJournal } from '../../../project/project-move-journal.js';
import { ensureProjectBinding } from '../project-binding.js';
import { resolveProjectMemoryContext } from '../project-memory-context.js';
import { backupRegistryRoot, bindingPath, readProjectBinding } from '../project-registry-files.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function centralFixture() {
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-move-negative-'));
  roots.push(root);
  const runtime = harnessRuntime(root);
  const oldRoot = join(root, 'old-checkout');
  const newRoot = join(root, 'new-checkout');
  mkdirSync(oldRoot, { recursive: true });
  mkdirSync(newRoot, { recursive: true });
  initTask(runtime, {
    project: oldRoot,
    id: 'move-task',
    objective: 'Negative move paths',
    acceptance: ['Fail closed'],
    nextAction: 'Reverify',
  });
  const centralRoot = resolveTaskRoot(runtime, oldRoot);
  const proposal = planProjectMove(runtime, oldRoot, newRoot);
  return { root, runtime, oldRoot, newRoot, centralRoot, proposal };
}

function crash(fixture: ReturnType<typeof centralFixture>, hook: string, extra: string[] = []) {
  const { root, runtime, oldRoot, newRoot, centralRoot, proposal } = fixture;
  const exit = crashInChild(moveCrashCode(), [root, oldRoot, newRoot, proposal.proposalId, hook]);
  expect(exit).toBe(9);
  clearFixtureLocks(root, [
    oldRoot,
    newRoot,
    centralRoot,
    backupRegistryRoot(runtime.stateRoot),
    ...extra,
  ]);
}

function ledger(centralRoot: string): string {
  return join(centralRoot, 'working', 'move-task', 'task.json');
}

test('central move rejects source drift introduced after planning', () => {
  const central = centralFixture();
  expect(() =>
    applyProjectMove(
      central.runtime,
      central.oldRoot,
      central.newRoot,
      central.proposal.proposalId,
      {
        beforeRebase: () => {
          writeFileSync(join(central.centralRoot, 'drift.txt'), 'Drift.\n');
        },
      },
    ),
  ).toThrow(/source changed/i);
  expect(readProjectBinding(central.runtime.stateRoot, central.newRoot)).toBeUndefined();
});

test('central move tolerates an orphan working directory', () => {
  const orphan = centralFixture();
  mkdirSync(join(orphan.centralRoot, 'working', 'orphan-dir'), { recursive: true });
  const fresh = planProjectMove(orphan.runtime, orphan.oldRoot, orphan.newRoot);
  expect(
    applyProjectMove(orphan.runtime, orphan.oldRoot, orphan.newRoot, fresh.proposalId),
  ).toMatchObject({ action: 'moved' });
});

test('central move fails closed on a malformed Task ledger', () => {
  const fixture = centralFixture();
  const { runtime, oldRoot, newRoot, centralRoot } = fixture;
  writeFileSync(ledger(centralRoot), '{ not valid json');
  const fresh = planProjectMove(runtime, oldRoot, newRoot);
  expect(() => applyProjectMove(runtime, oldRoot, newRoot, fresh.proposalId)).toThrow(/JSON/i);
  expect(readProjectBinding(runtime.stateRoot, newRoot)).toBeUndefined();
});

test('central move restores Tasks when removing the old binding hits an obstruction', () => {
  const fixture = centralFixture();
  const { runtime, oldRoot, newRoot, centralRoot, proposal } = fixture;
  const taskFile = join(centralRoot, 'working', 'move-task', 'task.json');
  const before = readFileSync(taskFile, 'utf8');

  expect(() =>
    applyProjectMove(runtime, oldRoot, newRoot, proposal.proposalId, {
      afterBindingPublish: () => {
        rmSync(bindingPath(runtime.stateRoot, oldRoot), { force: true });
        mkdirSync(bindingPath(runtime.stateRoot, oldRoot), { recursive: true });
      },
    }),
  ).toThrow();
  expect(readFileSync(taskFile, 'utf8')).toBe(before);
  expect(readProjectBinding(runtime.stateRoot, newRoot)).toBeUndefined();
  expect(existsSync(bindingPath(runtime.stateRoot, oldRoot))).toBe(true);
  expect(readMoveJournal(runtime, proposal.proposalId)?.status).toBe('failed');
});

test('apply without a binding or with a stale proposal fails closed', () => {
  const fixture = centralFixture();
  const { runtime, oldRoot, newRoot, centralRoot, proposal } = fixture;
  writeFileSync(join(centralRoot, 'drift.txt'), 'Drift after plan.\n');
  expect(() => applyProjectMove(runtime, oldRoot, newRoot, proposal.proposalId)).toThrow(/stale/i);

  rmSync(bindingPath(runtime.stateRoot, oldRoot), { force: true });
  expect(() => applyProjectMove(runtime, oldRoot, newRoot, proposal.proposalId)).toThrow(
    /existing binding/i,
  );
});

test('central move rejects a binding that appeared after planning', () => {
  const fixture = centralFixture();
  const { runtime, oldRoot, newRoot, centralRoot, proposal } = fixture;
  expect(() =>
    applyProjectMove(runtime, oldRoot, newRoot, proposal.proposalId, {
      beforeRebase: () => {
        ensureProjectBinding({
          stateRoot: runtime.stateRoot,
          projectRoot: newRoot,
          remoteUrls: [],
        });
      },
    }),
  ).toThrow(/already bound|already has a binding/i);
  expect(existsSync(join(newRoot, '.agent-docs'))).toBe(false);
  expect(existsSync(ledger(centralRoot))).toBe(true);
});

test('central move without a working tree completes', () => {
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-move-noworking-'));
  roots.push(root);
  const runtime = harnessRuntime(root);
  const oldRoot = join(root, 'old-checkout');
  const newRoot = join(root, 'new-checkout');
  mkdirSync(oldRoot, { recursive: true });
  mkdirSync(newRoot, { recursive: true });
  initializeProjectMemory(runtime, oldRoot);
  const centralRoot = resolveProjectMemoryContext(runtime, oldRoot).memoryRoot;
  const proposal = planProjectMove(runtime, oldRoot, newRoot);
  expect(applyProjectMove(runtime, oldRoot, newRoot, proposal.proposalId)).toMatchObject({
    action: 'moved',
  });
  expect(existsSync(join(centralRoot, 'metadata.sqlite'))).toBe(true);
  expect(existsSync(join(newRoot, '.agent-docs'))).toBe(false);
});

test('central move recovery converges after a crash before binding publication', () => {
  const fixture = centralFixture();
  const { runtime, oldRoot, newRoot, centralRoot, proposal } = fixture;
  crash(fixture, 'beforeBindingPublish');
  expect(readProjectBinding(runtime.stateRoot, oldRoot)).toBeDefined();
  expect(applyProjectMove(runtime, oldRoot, newRoot, proposal.proposalId)).toMatchObject({
    action: 'moved',
  });
  expect(readProjectBinding(runtime.stateRoot, oldRoot)).toBeUndefined();
  expect(readProjectBinding(runtime.stateRoot, newRoot)?.projectRoot).toBe(newRoot);
  expect(readMoveJournal(runtime, proposal.proposalId)?.status).toBe('complete');
  expect(existsSync(ledger(centralRoot))).toBe(true);
});

test('plan rejects conflict contexts, missing targets, and bound targets', () => {
  const conflict = centralProjectFixture();
  rmSync(conflict.memoryRoot, { recursive: true, force: true });
  const conflictTarget = join(conflict.root, 'conflict-target');
  mkdirSync(conflictTarget, { recursive: true });
  expect(() =>
    planProjectMove(conflict.centralRuntime, conflict.projectRoot, conflictTarget),
  ).toThrow(/bound central project Memory context/i);

  const fixture = centralFixture();
  const { root, runtime, oldRoot, newRoot } = fixture;
  expect(() => planProjectMove(runtime, oldRoot, join(root, 'missing-target'))).toThrow(
    /existing directory/i,
  );
  ensureProjectBinding({ stateRoot: runtime.stateRoot, projectRoot: newRoot, remoteUrls: [] });
  expect(() => planProjectMove(runtime, oldRoot, newRoot)).toThrow(/already has a binding/i);
});

test('plan rejects an unbound source checkout without initializing it', () => {
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-move-unbound-'));
  roots.push(root);
  const runtime = harnessRuntime(root);
  const oldRoot = join(root, 'old-checkout');
  const newRoot = join(root, 'new-checkout');
  mkdirSync(oldRoot, { recursive: true });
  mkdirSync(newRoot, { recursive: true });
  expect(() => planProjectMove(runtime, oldRoot, newRoot)).toThrow(
    /bound central project Memory context/i,
  );
  expect(readProjectBinding(runtime.stateRoot, oldRoot)).toBeUndefined();
});
