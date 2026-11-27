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
import { checkpointTask, initTask } from '../commands/task/task.js';
import { backupRegistryRoot, readProjectBinding } from '../lib/memory/project-registry-files.js';
import { initializeProjectMemory } from '../lib/project/project-memory.js';
import { applyProjectMove, planProjectMove } from '../lib/project/project-move.js';
import { readMoveJournal } from '../lib/project/project-move-journal.js';
import { clearFixtureLocks, crashInChild, moveCrashCode } from './helpers/crash-recovery.js';
import { capturedIo, harnessRuntime } from './helpers/harness.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function legacyMoveFixture() {
  const root = mkdtempSync(join(tmpdir(), 'harnessmith-legacy-move-recovery-'));
  roots.push(root);
  const runtime = harnessRuntime(root);
  const oldRoot = join(root, 'old-checkout');
  const newRoot = join(root, 'new-checkout');
  mkdirSync(oldRoot, { recursive: true });
  mkdirSync(newRoot, { recursive: true });
  initTask(runtime, {
    project: oldRoot,
    id: 'move-task',
    objective: 'Recover without destroying post-crash work',
    acceptance: ['Keep conflicting content'],
    nextAction: 'Reverify',
  });
  const proposal = planProjectMove(runtime, oldRoot, newRoot);
  const quarantinePath = join(
    oldRoot,
    `.agent-docs.move-quarantine-${proposal.proposalId.replace(/[^a-zA-Z0-9]/g, '')}`,
  );
  return { root, runtime, oldRoot, newRoot, proposal, quarantinePath };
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

function ledger(root: string, id: string): string {
  return join(root, '.agent-docs', 'working', id, 'task.json');
}

test('recovery never quarantines a rebuilt source after the quarantine cleanup completed', () => {
  const fixture = legacyMoveFixture();
  const { runtime, oldRoot, newRoot, proposal, quarantinePath } = fixture;
  crashMove(fixture, 'afterSourceQuarantine');
  // Simulate the quarantine rm completing before the hard exit, then real new
  // work being initialized at the old checkout by another process.
  rmSync(quarantinePath, { recursive: true, force: true });
  initializeProjectMemory(runtime, oldRoot);
  initTask(runtime, {
    project: oldRoot,
    id: 'new-source-task',
    objective: 'New work after the move',
    acceptance: ['Keep the new source'],
    nextAction: 'Continue',
  });
  checkpointTask(
    {
      project: oldRoot,
      id: 'new-source-task',
      summary: 'Real new source checkpoint',
      nextAction: 'Keep going',
    },
    capturedIo(),
    runtime,
  );
  const newSourceBefore = readFileSync(ledger(oldRoot, 'new-source-task'), 'utf8');
  const targetBefore = readFileSync(ledger(newRoot, 'move-task'), 'utf8');

  expect(() => applyProjectMove(runtime, oldRoot, newRoot, proposal.proposalId)).toThrow(
    /source|conflict|rebuilt/i,
  );
  expect(readFileSync(ledger(oldRoot, 'new-source-task'), 'utf8')).toBe(newSourceBefore);
  expect(readFileSync(ledger(newRoot, 'move-task'), 'utf8')).toBe(targetBefore);
  expect(readProjectBinding(runtime.stateRoot, newRoot)).toBeDefined();
  expect(readProjectBinding(runtime.stateRoot, oldRoot)).toBeUndefined();
  expect(readMoveJournal(runtime, proposal.proposalId)?.status).not.toBe('complete');
});

test('recovery refuses to overwrite a target checkpoint written after a pre-binding crash', () => {
  const fixture = legacyMoveFixture();
  const { runtime, oldRoot, newRoot, proposal } = fixture;
  crashMove(fixture, 'beforeBindingPublish');
  checkpointTask(
    {
      project: newRoot,
      id: 'move-task',
      summary: 'Target checkpoint after crash',
      nextAction: 'Keep target work',
    },
    capturedIo(),
    runtime,
  );
  const targetBefore = readFileSync(ledger(newRoot, 'move-task'), 'utf8');
  const sourceBefore = readFileSync(ledger(oldRoot, 'move-task'), 'utf8');

  expect(() => applyProjectMove(runtime, oldRoot, newRoot, proposal.proposalId)).toThrow(
    /target|overwritten|conflict|drift/i,
  );
  expect(readFileSync(ledger(newRoot, 'move-task'), 'utf8')).toBe(targetBefore);
  expect(readFileSync(ledger(oldRoot, 'move-task'), 'utf8')).toBe(sourceBefore);
  expect(readProjectBinding(runtime.stateRoot, oldRoot)).toBeDefined();
  expect(readProjectBinding(runtime.stateRoot, newRoot)).toBeUndefined();
  expect(readMoveJournal(runtime, proposal.proposalId)?.status).not.toBe('complete');
});

test('recovery completes the legitimate dual-binding state without rewriting the exact target', () => {
  const fixture = legacyMoveFixture();
  const { runtime, oldRoot, newRoot, proposal } = fixture;
  crashMove(fixture, 'afterBindingPublish');
  expect(readProjectBinding(runtime.stateRoot, oldRoot)).toBeDefined();
  expect(readProjectBinding(runtime.stateRoot, newRoot)).toBeDefined();
  const targetBefore = readFileSync(ledger(newRoot, 'move-task'), 'utf8');

  expect(applyProjectMove(runtime, oldRoot, newRoot, proposal.proposalId)).toMatchObject({
    action: 'moved',
  });
  expect(readFileSync(ledger(newRoot, 'move-task'), 'utf8')).toBe(targetBefore);
  expect(readProjectBinding(runtime.stateRoot, oldRoot)).toBeUndefined();
  expect(readProjectBinding(runtime.stateRoot, newRoot)?.projectRoot).toBe(newRoot);
  expect(existsSync(join(oldRoot, '.agent-docs'))).toBe(false);
  expect(readMoveJournal(runtime, proposal.proposalId)?.status).toBe('complete');
});

test('recovery conflicts on a drifted target in the dual-binding state and keeps both bindings', () => {
  const fixture = legacyMoveFixture();
  const { runtime, oldRoot, newRoot, proposal } = fixture;
  crashMove(fixture, 'afterBindingPublish');
  checkpointTask(
    {
      project: newRoot,
      id: 'move-task',
      summary: 'Target checkpoint during dual binding',
      nextAction: 'Keep target work',
    },
    capturedIo(),
    runtime,
  );
  const targetBefore = readFileSync(ledger(newRoot, 'move-task'), 'utf8');

  expect(() => applyProjectMove(runtime, oldRoot, newRoot, proposal.proposalId)).toThrow(
    /drift|conflict|changed|overwritten/i,
  );
  expect(readFileSync(ledger(newRoot, 'move-task'), 'utf8')).toBe(targetBefore);
  expect(readProjectBinding(runtime.stateRoot, oldRoot)).toBeDefined();
  expect(readProjectBinding(runtime.stateRoot, newRoot)).toBeDefined();
  expect(readMoveJournal(runtime, proposal.proposalId)?.status).not.toBe('complete');
});

test('recovery refuses to rebase a source that drifted after a pre-binding crash', () => {
  const fixture = legacyMoveFixture();
  const { runtime, oldRoot, newRoot, proposal } = fixture;
  crashMove(fixture, 'beforeBindingPublish');
  checkpointTask(
    {
      project: oldRoot,
      id: 'move-task',
      summary: 'Source checkpoint after crash',
      nextAction: 'Keep source work',
    },
    capturedIo(),
    runtime,
  );
  const sourceBefore = readFileSync(ledger(oldRoot, 'move-task'), 'utf8');
  const targetBefore = readFileSync(ledger(newRoot, 'move-task'), 'utf8');

  expect(() => applyProjectMove(runtime, oldRoot, newRoot, proposal.proposalId)).toThrow(
    /source|drift|conflict|changed/i,
  );
  expect(readFileSync(ledger(oldRoot, 'move-task'), 'utf8')).toBe(sourceBefore);
  expect(readFileSync(ledger(newRoot, 'move-task'), 'utf8')).toBe(targetBefore);
  expect(readProjectBinding(runtime.stateRoot, oldRoot)).toBeDefined();
  expect(readProjectBinding(runtime.stateRoot, newRoot)).toBeUndefined();
  expect(readMoveJournal(runtime, proposal.proposalId)?.status).not.toBe('complete');
});

test('recovery only restores a quarantined original whose digest still matches', () => {
  const fixture = legacyMoveFixture();
  const { runtime, oldRoot, newRoot, proposal, quarantinePath } = fixture;
  crashMove(fixture, 'beforeBindingPublish');
  renameSync(join(oldRoot, '.agent-docs'), quarantinePath);
  writeFileSync(join(quarantinePath, 'tamper.txt'), 'Tampered quarantine bytes.\n');

  expect(() => applyProjectMove(runtime, oldRoot, newRoot, proposal.proposalId)).toThrow(
    /source|missing|conflict/i,
  );
  expect(existsSync(quarantinePath)).toBe(true);
  expect(existsSync(join(oldRoot, '.agent-docs'))).toBe(false);
  expect(readProjectBinding(runtime.stateRoot, oldRoot)).toBeDefined();
  expect(readProjectBinding(runtime.stateRoot, newRoot)).toBeUndefined();
  expect(readMoveJournal(runtime, proposal.proposalId)?.status).not.toBe('complete');
});
