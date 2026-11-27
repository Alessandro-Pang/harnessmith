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
import {
  backupRegistryRoot,
  bindingPath,
  readProjectBinding,
} from '../lib/memory/project-registry-files.js';
import { applyProjectMove, planProjectMove } from '../lib/project/project-move.js';
import { clearFixtureLocks, crashInChild, moveCrashCode } from './helpers/crash-recovery.js';
import { harnessRuntime } from './helpers/harness.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function legacyMoveFixture() {
  const root = mkdtempSync(join(tmpdir(), 'harnessmith-legacy-move-tx-'));
  roots.push(root);
  const runtime = harnessRuntime(root);
  const oldRoot = join(root, 'old-checkout');
  const newRoot = join(root, 'new-checkout');
  mkdirSync(oldRoot, { recursive: true });
  mkdirSync(newRoot, { recursive: true });
  initTask(runtime, {
    project: oldRoot,
    id: 'move-task',
    objective: 'Move legacy Memory safely',
    acceptance: ['Keep user content'],
    nextAction: 'Reverify',
  });
  const proposal = planProjectMove(runtime, oldRoot, newRoot);
  return { root, runtime, oldRoot, newRoot, proposal };
}

function crashMove(fixture: ReturnType<typeof legacyMoveFixture>, hook: string): void {
  const { root, runtime, oldRoot, newRoot, proposal } = fixture;
  const exit = crashInChild(moveCrashCode(), [root, oldRoot, newRoot, proposal.proposalId, hook]);
  expect(exit).toBe(9);
  clearFixtureLocks(root, [
    oldRoot,
    newRoot,
    join(oldRoot, '.agent-docs'),
    join(newRoot, '.agent-docs'),
    backupRegistryRoot(runtime.stateRoot),
  ]);
}

test('legacy move refuses a target Memory tree that appeared after planning', () => {
  const fixture = legacyMoveFixture();
  const { runtime, oldRoot, newRoot, proposal } = fixture;
  const userFile = join(newRoot, '.agent-docs', 'user-note.md');
  const ledger = join(oldRoot, '.agent-docs', 'working', 'move-task', 'task.json');
  const before = readFileSync(ledger, 'utf8');

  expect(() =>
    applyProjectMove(runtime, oldRoot, newRoot, proposal.proposalId, {
      beforeRebase: () => {
        mkdirSync(join(newRoot, '.agent-docs'), { recursive: true });
        writeFileSync(userFile, 'User content created after planning.\n');
      },
    }),
  ).toThrow(/target|exists|Memory/i);
  expect(readFileSync(userFile, 'utf8')).toBe('User content created after planning.\n');
  expect(readFileSync(ledger, 'utf8')).toBe(before);
  expect(readProjectBinding(runtime.stateRoot, oldRoot)?.projectRoot).toBe(oldRoot);
  expect(readProjectBinding(runtime.stateRoot, newRoot)).toBeUndefined();
});

test('legacy move failure removes only claimed files and preserves user content', () => {
  const fixture = legacyMoveFixture();
  const { runtime, oldRoot, newRoot, proposal } = fixture;
  const userFile = join(newRoot, '.agent-docs', 'user-note.md');

  expect(() =>
    applyProjectMove(runtime, oldRoot, newRoot, proposal.proposalId, {
      beforeBindingPublish: () => {
        mkdirSync(bindingPath(runtime.stateRoot, newRoot), { recursive: true });
        writeFileSync(userFile, 'Concurrent user content.\n');
      },
    }),
  ).toThrow();
  expect(readFileSync(userFile, 'utf8')).toBe('Concurrent user content.\n');
  expect(existsSync(join(newRoot, '.agent-docs', 'working', 'move-task', 'task.json'))).toBe(false);
  expect(existsSync(join(oldRoot, '.agent-docs', 'working', 'move-task', 'task.json'))).toBe(true);
  expect(readProjectBinding(runtime.stateRoot, oldRoot)?.projectRoot).toBe(oldRoot);
});

test('legacy move recovers a hard crash before binding publication', () => {
  const fixture = legacyMoveFixture();
  const { runtime, oldRoot, newRoot, proposal } = fixture;
  crashMove(fixture, 'beforeBindingPublish');
  expect(existsSync(join(newRoot, '.agent-docs', 'working', 'move-task', 'task.json'))).toBe(true);
  expect(existsSync(join(oldRoot, '.agent-docs', 'working', 'move-task', 'task.json'))).toBe(true);
  expect(readProjectBinding(runtime.stateRoot, newRoot)).toBeUndefined();

  expect(applyProjectMove(runtime, oldRoot, newRoot, proposal.proposalId)).toMatchObject({
    action: 'moved',
  });
  expect(existsSync(join(oldRoot, '.agent-docs'))).toBe(false);
  expect(readProjectBinding(runtime.stateRoot, oldRoot)).toBeUndefined();
  expect(readProjectBinding(runtime.stateRoot, newRoot)?.projectRoot).toBe(newRoot);
  const task = JSON.parse(
    readFileSync(join(newRoot, '.agent-docs', 'working', 'move-task', 'task.json'), 'utf8'),
  ) as { projectRoot: string };
  expect(task.projectRoot).toBe(newRoot);
});

test('legacy move recovers a hard crash after the source quarantine', () => {
  const fixture = legacyMoveFixture();
  const { runtime, oldRoot, newRoot, proposal } = fixture;
  crashMove(fixture, 'afterSourceQuarantine');
  expect(existsSync(join(oldRoot, '.agent-docs'))).toBe(false);
  expect(readProjectBinding(runtime.stateRoot, newRoot)).toBeDefined();
  expect(readProjectBinding(runtime.stateRoot, oldRoot)).toBeUndefined();

  expect(applyProjectMove(runtime, oldRoot, newRoot, proposal.proposalId)).toMatchObject({
    action: 'moved',
  });
  expect(readdirSync(oldRoot).filter((name) => name.startsWith('.agent-docs'))).toEqual([]);
  expect(readProjectBinding(runtime.stateRoot, newRoot)?.projectRoot).toBe(newRoot);
  expect(existsSync(join(newRoot, '.agent-docs', 'working', 'move-task', 'task.json'))).toBe(true);
});
