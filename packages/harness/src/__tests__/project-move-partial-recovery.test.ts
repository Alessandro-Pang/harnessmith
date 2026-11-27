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
import {
  applyProjectMemoryMigration,
  planProjectMemoryMigration,
} from '../lib/project/project-memory-migration.js';
import { applyProjectMove, planProjectMove } from '../lib/project/project-move.js';
import { readMoveJournal } from '../lib/project/project-move-journal.js';
import { clearFixtureLocks, crashInChild, moveCrashCode } from './helpers/crash-recovery.js';
import { harnessRuntime } from './helpers/harness.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function legacyFixture() {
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
  const proposal = planProjectMove(runtime, oldRoot, newRoot);
  return { root, runtime, oldRoot, newRoot, proposal };
}

function centralFixture() {
  const base = legacyFixture();
  const { runtime, oldRoot, newRoot } = base;
  initializeCentralStore(runtime);
  const migration = planProjectMemoryMigration(runtime, oldRoot);
  applyProjectMemoryMigration(runtime, oldRoot, migration.proposalId);
  const centralRoot = resolveProjectMemoryContext(runtime, oldRoot).memoryRoot;
  const proposal = planProjectMove(runtime, oldRoot, newRoot);
  return { ...base, centralRoot, proposal };
}

function crash(
  fixture: ReturnType<typeof legacyFixture>,
  hook: string,
  extraRoots: string[] = [],
): void {
  const { root, runtime, oldRoot, newRoot, proposal } = fixture;
  const exit = crashInChild(moveCrashCode(), [root, oldRoot, newRoot, proposal.proposalId, hook]);
  expect(exit).toBe(9);
  clearFixtureLocks(root, [
    oldRoot,
    newRoot,
    join(oldRoot, '.agent-docs'),
    join(newRoot, '.agent-docs'),
    backupRegistryRoot(runtime.stateRoot),
    ...extraRoots,
  ]);
}

function journalFile(runtime: ReturnType<typeof harnessRuntime>, proposalId: string): string {
  return join(
    backupRegistryRoot(runtime.stateRoot),
    'moves',
    `${proposalId.replace(/[^a-zA-Z0-9]/g, '')}.json`,
  );
}

function stripRebasedDigest(fixture: ReturnType<typeof legacyFixture>): void {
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

test('a partial target without a recorded rebased digest is rewritten and the move completes', () => {
  const fixture = legacyFixture();
  const { runtime, oldRoot, newRoot, proposal } = fixture;
  crash(fixture, 'beforeBindingPublish');
  // Simulate the hard exit landing after writeValidated but before the journal
  // update that records rebasedDigest: the journal still has its first bytes.
  stripRebasedDigest(fixture);
  expect(readMoveJournal(runtime, proposal.proposalId)?.rebasedDigest).toBeUndefined();

  expect(applyProjectMove(runtime, oldRoot, newRoot, proposal.proposalId)).toMatchObject({
    action: 'moved',
  });
  const task = JSON.parse(
    readFileSync(join(newRoot, '.agent-docs', 'working', 'move-task', 'task.json'), 'utf8'),
  ) as { projectRoot: string };
  expect(task.projectRoot).toBe(newRoot);
  expect(existsSync(join(oldRoot, '.agent-docs'))).toBe(false);
  expect(readProjectBinding(runtime.stateRoot, oldRoot)).toBeUndefined();
  expect(readProjectBinding(runtime.stateRoot, newRoot)?.projectRoot).toBe(newRoot);
  const journal = readMoveJournal(runtime, proposal.proposalId);
  expect(journal?.status).toBe('complete');
  expect(typeof journal?.rebasedDigest).toBe('string');
});

test('a partial target with unknown content fails closed and preserves everything', () => {
  const fixture = legacyFixture();
  const { runtime, oldRoot, newRoot, proposal } = fixture;
  crash(fixture, 'beforeBindingPublish');
  stripRebasedDigest(fixture);
  const userFile = join(newRoot, '.agent-docs', 'user-note.md');
  writeFileSync(userFile, 'Unknown user content.\n');
  const sourceLedger = join(oldRoot, '.agent-docs', 'working', 'move-task', 'task.json');
  const sourceBefore = readFileSync(sourceLedger, 'utf8');

  expect(() => applyProjectMove(runtime, oldRoot, newRoot, proposal.proposalId)).toThrow(
    /unknown content/i,
  );
  expect(readFileSync(userFile, 'utf8')).toBe('Unknown user content.\n');
  expect(readFileSync(sourceLedger, 'utf8')).toBe(sourceBefore);
  expect(readProjectBinding(runtime.stateRoot, oldRoot)).toBeDefined();
  expect(readProjectBinding(runtime.stateRoot, newRoot)).toBeUndefined();
  expect(readMoveJournal(runtime, proposal.proposalId)?.status).toBe('pending');
});

test('legacy recovery refuses a drifted old binding and preserves the registry', () => {
  const fixture = legacyFixture();
  const { runtime, oldRoot, newRoot, proposal } = fixture;
  crash(fixture, 'beforeBindingPublish');
  driftBinding(bindingPath(runtime.stateRoot, oldRoot));

  expect(() => applyProjectMove(runtime, oldRoot, newRoot, proposal.proposalId)).toThrow(
    /old binding does not match/i,
  );
  expect(readProjectBinding(runtime.stateRoot, newRoot)).toBeUndefined();
  expect(readMoveJournal(runtime, proposal.proposalId)?.status).toBe('pending');
});

test('legacy recovery refuses a drifted new binding in the dual-binding state', () => {
  const fixture = legacyFixture();
  const { runtime, oldRoot, newRoot, proposal } = fixture;
  crash(fixture, 'afterBindingPublish');
  driftBinding(bindingPath(runtime.stateRoot, newRoot));

  expect(() => applyProjectMove(runtime, oldRoot, newRoot, proposal.proposalId)).toThrow(
    /new binding does not match/i,
  );
  expect(readProjectBinding(runtime.stateRoot, oldRoot)).toBeDefined();
  expect(readMoveJournal(runtime, proposal.proposalId)?.status).toBe('pending');
});

test('legacy recovery fails closed when both bindings are missing', () => {
  const fixture = legacyFixture();
  const { runtime, oldRoot, newRoot, proposal } = fixture;
  crash(fixture, 'beforeBindingPublish');
  rmSync(bindingPath(runtime.stateRoot, oldRoot), { force: true });

  expect(() => applyProjectMove(runtime, oldRoot, newRoot, proposal.proposalId)).toThrow(
    /bindings are missing/i,
  );
  expect(readMoveJournal(runtime, proposal.proposalId)?.status).toBe('pending');
});

test('central recovery refuses a drifted old binding', () => {
  const fixture = centralFixture();
  const { runtime, oldRoot, newRoot, centralRoot, proposal } = fixture;
  crash(fixture, 'beforeBindingPublish', [centralRoot]);
  driftBinding(bindingPath(runtime.stateRoot, oldRoot));

  expect(() => applyProjectMove(runtime, oldRoot, newRoot, proposal.proposalId)).toThrow(
    /old binding does not match/i,
  );
  expect(readProjectBinding(runtime.stateRoot, newRoot)).toBeUndefined();
  expect(readMoveJournal(runtime, proposal.proposalId)?.status).toBe('pending');
});

test('central recovery refuses a drifted new binding in the dual-binding state', () => {
  const fixture = centralFixture();
  const { runtime, oldRoot, newRoot, centralRoot, proposal } = fixture;
  crash(fixture, 'afterBindingPublish', [centralRoot]);
  driftBinding(bindingPath(runtime.stateRoot, newRoot));

  expect(() => applyProjectMove(runtime, oldRoot, newRoot, proposal.proposalId)).toThrow(
    /new binding does not match/i,
  );
  expect(readProjectBinding(runtime.stateRoot, oldRoot)).toBeDefined();
  expect(readMoveJournal(runtime, proposal.proposalId)?.status).toBe('pending');
});

test('central recovery fails closed when both bindings are missing', () => {
  const fixture = centralFixture();
  const { runtime, oldRoot, newRoot, centralRoot, proposal } = fixture;
  crash(fixture, 'beforeBindingPublish', [centralRoot]);
  rmSync(bindingPath(runtime.stateRoot, oldRoot), { force: true });

  expect(() => applyProjectMove(runtime, oldRoot, newRoot, proposal.proposalId)).toThrow(
    /bindings are missing/i,
  );
  expect(readMoveJournal(runtime, proposal.proposalId)?.status).toBe('pending');
});
