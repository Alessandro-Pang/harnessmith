import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { initTask } from '../commands/task/task.js';
import { resolveProjectMemoryContext } from '../lib/memory/project/project-memory-context.js';
import {
  backupRegistryRoot,
  bindingPath,
  readProjectBinding,
} from '../lib/memory/project/project-registry-files.js';
import { applyProjectMove, planProjectMove } from '../lib/project/project-move.js';
import { readMoveJournal } from '../lib/project/project-move-journal.js';
import { clearFixtureLocks, crashInChild, moveCrashCode } from './helpers/crash-recovery.js';
import { harnessRuntime } from './helpers/harness.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function centralFixture() {
  const root = mkdtempSync(join(tmpdir(), 'harnessmith-move-partial-'));
  roots.push(root);
  const runtime = harnessRuntime(root);
  const oldRoot = join(root, 'old-checkout');
  const newRoot = join(root, 'new-checkout');
  mkdirSync(oldRoot, { recursive: true });
  mkdirSync(newRoot, { recursive: true });
  initTask(runtime, {
    project: oldRoot,
    id: 'move-task',
    objective: 'Partial target recovery',
    acceptance: ['Converge without data loss'],
    nextAction: 'Reverify',
  });
  const centralRoot = resolveProjectMemoryContext(runtime, oldRoot).memoryRoot;
  const proposal = planProjectMove(runtime, oldRoot, newRoot);
  return { root, runtime, oldRoot, newRoot, centralRoot, proposal };
}

function crash(fixture: ReturnType<typeof centralFixture>, hook: string): void {
  const { root, runtime, oldRoot, newRoot, centralRoot, proposal } = fixture;
  const exit = crashInChild(moveCrashCode(), [root, oldRoot, newRoot, proposal.proposalId, hook]);
  expect(exit).toBe(9);
  clearFixtureLocks(root, [oldRoot, newRoot, centralRoot, backupRegistryRoot(runtime.stateRoot)]);
}

function journalFile(runtime: ReturnType<typeof harnessRuntime>, proposalId: string): string {
  return join(
    backupRegistryRoot(runtime.stateRoot),
    'moves',
    `${proposalId.replace(/[^a-zA-Z0-9]/g, '')}.json`,
  );
}

function stripRebasedDigest(fixture: ReturnType<typeof centralFixture>): void {
  const file = journalFile(fixture.runtime, fixture.proposal.proposalId);
  const journal = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
  delete journal.rebasedDigest;
  writeFileSync(file, `${JSON.stringify(journal, null, 2)}\n`);
}

function driftBinding(file: string): void {
  const binding = JSON.parse(readFileSync(file, 'utf8')) as { workspaceId: string };
  writeFileSync(
    file,
    `${JSON.stringify({ ...binding, workspaceId: 'ws_00000000-0000-4000-8000-011111100000' }, null, 2)}\n`,
  );
}

test('a partial rebase without a recorded rebased digest is rewritten and the move completes', () => {
  const fixture = centralFixture();
  const { runtime, oldRoot, newRoot, centralRoot, proposal } = fixture;
  crash(fixture, 'beforeBindingPublish');
  // Simulate the hard exit landing after writeValidated but before the journal
  // update that records rebasedDigest: the journal still has its first bytes.
  stripRebasedDigest(fixture);
  expect(readMoveJournal(runtime, proposal.proposalId)?.rebasedDigest).toBeUndefined();

  expect(applyProjectMove(runtime, oldRoot, newRoot, proposal.proposalId)).toMatchObject({
    action: 'moved',
  });
  const task = JSON.parse(
    readFileSync(join(centralRoot, 'working', 'move-task', 'task.json'), 'utf8'),
  ) as { projectRoot: string };
  expect(task.projectRoot).toBe(newRoot);
  expect(readProjectBinding(runtime.stateRoot, oldRoot)).toBeUndefined();
  expect(readProjectBinding(runtime.stateRoot, newRoot)?.projectRoot).toBe(newRoot);
  const journal = readMoveJournal(runtime, proposal.proposalId);
  expect(journal?.status).toBe('complete');
  expect(typeof journal?.rebasedDigest).toBe('string');
});

test('recovery fails closed on unknown untyped content in the central root', () => {
  const fixture = centralFixture();
  const { runtime, oldRoot, newRoot, centralRoot, proposal } = fixture;
  crash(fixture, 'beforeBindingPublish');
  stripRebasedDigest(fixture);
  const userFile = join(centralRoot, 'user-note.md');
  writeFileSync(userFile, 'Unknown user content.\n');

  expect(() => applyProjectMove(runtime, oldRoot, newRoot, proposal.proposalId)).toThrow();
  expect(readFileSync(userFile, 'utf8')).toBe('Unknown user content.\n');
  expect(readProjectBinding(runtime.stateRoot, oldRoot)).toBeDefined();
  expect(readProjectBinding(runtime.stateRoot, newRoot)).toBeUndefined();
});

test('central recovery refuses a drifted old binding', () => {
  const fixture = centralFixture();
  const { runtime, oldRoot, newRoot, proposal } = fixture;
  crash(fixture, 'beforeBindingPublish');
  driftBinding(bindingPath(runtime.stateRoot, oldRoot));

  expect(() => applyProjectMove(runtime, oldRoot, newRoot, proposal.proposalId)).toThrow(
    /old binding does not match/i,
  );
  expect(readProjectBinding(runtime.stateRoot, newRoot)).toBeUndefined();
  expect(readMoveJournal(runtime, proposal.proposalId)?.status).toBe('pending');
});

test('central recovery refuses a drifted new binding in the dual-binding state', () => {
  const fixture = centralFixture();
  const { runtime, oldRoot, newRoot, proposal } = fixture;
  crash(fixture, 'afterBindingPublish');
  driftBinding(bindingPath(runtime.stateRoot, newRoot));

  expect(() => applyProjectMove(runtime, oldRoot, newRoot, proposal.proposalId)).toThrow(
    /new binding does not match/i,
  );
  expect(readProjectBinding(runtime.stateRoot, oldRoot)).toBeDefined();
  expect(readMoveJournal(runtime, proposal.proposalId)?.status).toBe('pending');
});

test('central recovery fails closed when both bindings are missing', () => {
  const fixture = centralFixture();
  const { runtime, oldRoot, newRoot, proposal } = fixture;
  crash(fixture, 'beforeBindingPublish');
  rmSync(bindingPath(runtime.stateRoot, oldRoot), { force: true });

  expect(() => applyProjectMove(runtime, oldRoot, newRoot, proposal.proposalId)).toThrow(
    /bindings are missing/i,
  );
  expect(readMoveJournal(runtime, proposal.proposalId)?.status).toBe('pending');
});
