import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
import { applyProjectMove, planProjectMove } from '../../../project/project-move.js';
import { readMoveJournal } from '../../../project/project-move-journal.js';
import { resolveProjectMemoryContext } from '../project-memory-context.js';
import { backupRegistryRoot, bindingPath, readProjectBinding } from '../project-registry-files.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function centralFixture() {
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-move-replay-'));
  roots.push(root);
  const runtime = harnessRuntime(root);
  const oldRoot = join(root, 'old-checkout');
  const newRoot = join(root, 'new-checkout');
  mkdirSync(oldRoot, { recursive: true });
  mkdirSync(newRoot, { recursive: true });
  initTask(runtime, {
    project: oldRoot,
    id: 'move-task',
    objective: 'Replay and journal identity',
    acceptance: ['Idempotent replay'],
    nextAction: 'Reverify',
  });
  const centralRoot = resolveProjectMemoryContext(runtime, oldRoot).memoryRoot;
  const taskRoot = resolveTaskRoot(runtime, oldRoot);
  const proposal = planProjectMove(runtime, oldRoot, newRoot);
  return { root, runtime, oldRoot, newRoot, centralRoot, taskRoot, proposal };
}

function journalFile(runtime: ReturnType<typeof harnessRuntime>, proposalId: string): string {
  return join(
    backupRegistryRoot(runtime.stateRoot),
    'moves',
    `${proposalId.replace(/[^a-zA-Z0-9]/g, '')}.json`,
  );
}

function crash(fixture: ReturnType<typeof centralFixture>, hook: string): void {
  const { root, runtime, oldRoot, newRoot, centralRoot, proposal } = fixture;
  const exit = crashInChild(moveCrashCode(), [root, oldRoot, newRoot, proposal.proposalId, hook]);
  expect(exit).toBe(9);
  clearFixtureLocks(root, [oldRoot, newRoot, centralRoot, backupRegistryRoot(runtime.stateRoot)]);
}

test('plan surfaces the pending move journal after a crash instead of failing on the target', () => {
  const fixture = centralFixture();
  const { runtime, oldRoot, newRoot, centralRoot, proposal } = fixture;
  crash(fixture, 'beforeBindingPublish');

  const replanned = planProjectMove(runtime, oldRoot, newRoot);
  expect(replanned.proposalId).toBe(proposal.proposalId);
  expect(replanned).toMatchObject({
    oldRoot,
    newRoot,
    schemaVersion: 2,
    targetMemoryRoot: centralRoot,
  });
});

test('plan rejects an invalid or old journal file in the moves registry', () => {
  const fixture = centralFixture();
  const { runtime, oldRoot, newRoot } = fixture;
  mkdirSync(join(backupRegistryRoot(runtime.stateRoot), 'moves'), { recursive: true });
  writeFileSync(
    join(backupRegistryRoot(runtime.stateRoot), 'moves', 'corrupt.json'),
    `${JSON.stringify({ schemaVersion: 2 })}\n`,
  );
  expect(() => planProjectMove(runtime, oldRoot, newRoot)).toThrow(/Invalid project move journal/i);
  writeFileSync(
    join(backupRegistryRoot(runtime.stateRoot), 'moves', 'corrupt.json'),
    `${JSON.stringify({ schemaVersion: 1, proposalId: 'sha256:old', status: 'pending' })}\n`,
  );
  expect(() => planProjectMove(runtime, oldRoot, newRoot)).toThrow(/Invalid project move journal/i);
});

test('plan rejects a pending journal whose proposal identity was tampered', () => {
  const fixture = centralFixture();
  const { runtime, oldRoot, newRoot, proposal } = fixture;
  crash(fixture, 'beforeBindingPublish');
  const file = journalFile(runtime, proposal.proposalId);
  const journal = JSON.parse(readFileSync(file, 'utf8')) as { proposal: { sourceDigest: string } };
  journal.proposal.sourceDigest = '0'.repeat(64);
  writeFileSync(file, `${JSON.stringify(journal, null, 2)}\n`);

  expect(() => planProjectMove(runtime, oldRoot, newRoot)).toThrow(/identity/i);
});

test('re-applying a completed central move is idempotent and touches nothing', () => {
  const fixture = centralFixture();
  const { runtime, oldRoot, newRoot, taskRoot, proposal } = fixture;
  expect(applyProjectMove(runtime, oldRoot, newRoot, proposal.proposalId)).toMatchObject({
    action: 'moved',
  });
  const targetLedger = join(taskRoot, 'working', 'move-task', 'task.json');
  const before = readFileSync(targetLedger, 'utf8');

  expect(applyProjectMove(runtime, oldRoot, newRoot, proposal.proposalId)).toMatchObject({
    action: 'moved',
    proposalId: proposal.proposalId,
  });
  expect(readFileSync(targetLedger, 'utf8')).toBe(before);
  expect(existsSync(join(oldRoot, '.agent-docs'))).toBe(false);
  expect(readProjectBinding(runtime.stateRoot, oldRoot)).toBeUndefined();
  expect(resolveProjectMemoryContext(runtime, newRoot).resolution).toBe('bound');
  expect(readMoveJournal(runtime, proposal.proposalId)?.status).toBe('complete');
});

test('a completed move refuses replay when the new binding was deleted', () => {
  const fixture = centralFixture();
  const { runtime, oldRoot, newRoot, taskRoot, proposal } = fixture;
  applyProjectMove(runtime, oldRoot, newRoot, proposal.proposalId);
  rmSync(bindingPath(runtime.stateRoot, newRoot), { force: true });
  const targetLedger = join(taskRoot, 'working', 'move-task', 'task.json');
  const before = readFileSync(targetLedger, 'utf8');

  expect(() => applyProjectMove(runtime, oldRoot, newRoot, proposal.proposalId)).toThrow(
    /bindings do not match/i,
  );
  expect(readProjectBinding(runtime.stateRoot, newRoot)).toBeUndefined();
  expect(readProjectBinding(runtime.stateRoot, oldRoot)).toBeUndefined();
  expect(readFileSync(targetLedger, 'utf8')).toBe(before);
  expect(readMoveJournal(runtime, proposal.proposalId)?.status).toBe('complete');
});

test('a completed move refuses replay when the new binding drifted and keeps it', () => {
  const fixture = centralFixture();
  const { runtime, oldRoot, newRoot, proposal } = fixture;
  applyProjectMove(runtime, oldRoot, newRoot, proposal.proposalId);
  const file = bindingPath(runtime.stateRoot, newRoot);
  const binding = JSON.parse(readFileSync(file, 'utf8')) as { workspaceId: string };
  const drifted = { ...binding, workspaceId: 'ws_00000000-0000-4000-8000-011111100000' };
  writeFileSync(file, `${JSON.stringify(drifted, null, 2)}\n`);
  const before = readFileSync(file, 'utf8');

  expect(() => applyProjectMove(runtime, oldRoot, newRoot, proposal.proposalId)).toThrow(
    /bindings do not match/i,
  );
  expect(readFileSync(file, 'utf8')).toBe(before);
  expect(readMoveJournal(runtime, proposal.proposalId)?.status).toBe('complete');
});

test('a completed move refuses replay when the old binding was recreated', () => {
  const fixture = centralFixture();
  const { runtime, oldRoot, newRoot, proposal } = fixture;
  applyProjectMove(runtime, oldRoot, newRoot, proposal.proposalId);
  const journal = readMoveJournal(runtime, proposal.proposalId);
  if (!journal) throw new Error('Expected move journal');
  writeFileSync(
    bindingPath(runtime.stateRoot, oldRoot),
    `${JSON.stringify(journal.oldBinding, null, 2)}\n`,
  );

  expect(() => applyProjectMove(runtime, oldRoot, newRoot, proposal.proposalId)).toThrow(
    /bindings do not match/i,
  );
  expect(readProjectBinding(runtime.stateRoot, oldRoot)).toBeDefined();
  expect(readProjectBinding(runtime.stateRoot, newRoot)).toBeDefined();
});

test('apply refuses a journal whose roots do not match the request', () => {
  const fixture = centralFixture();
  const { root, runtime, oldRoot, newRoot, proposal } = fixture;
  crash(fixture, 'beforeBindingPublish');
  expect(() =>
    applyProjectMove(runtime, oldRoot, join(root, 'other-checkout'), proposal.proposalId),
  ).toThrow(/roots/i);
  expect(readProjectBinding(runtime.stateRoot, newRoot)).toBeUndefined();
});

test('apply rejects a corrupt or misidentified move journal file', () => {
  const fixture = centralFixture();
  const { runtime, oldRoot, newRoot, proposal } = fixture;
  const file = journalFile(runtime, proposal.proposalId);
  mkdirSync(join(backupRegistryRoot(runtime.stateRoot), 'moves'), { recursive: true });
  writeFileSync(file, `${JSON.stringify({ schemaVersion: 1, proposalId: proposal.proposalId })}\n`);
  expect(() => applyProjectMove(runtime, oldRoot, newRoot, proposal.proposalId)).toThrow(
    /Invalid project move journal/i,
  );

  rmSync(file, { force: true });
  crash(fixture, 'beforeBindingPublish');
  const journal = JSON.parse(readFileSync(file, 'utf8')) as { proposalId: string };
  writeFileSync(file, `${JSON.stringify({ ...journal, proposalId: 'sha256:other' }, null, 2)}\n`);
  expect(() => applyProjectMove(runtime, oldRoot, newRoot, proposal.proposalId)).toThrow(
    /Invalid project move journal/i,
  );
});
