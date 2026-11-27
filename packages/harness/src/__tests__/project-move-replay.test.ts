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
  const root = mkdtempSync(join(tmpdir(), 'harnessmith-move-replay-'));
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
  const proposal = planProjectMove(runtime, oldRoot, newRoot);
  return { root, runtime, oldRoot, newRoot, proposal };
}

function journalFile(runtime: ReturnType<typeof harnessRuntime>, proposalId: string): string {
  return join(
    backupRegistryRoot(runtime.stateRoot),
    'moves',
    `${proposalId.replace(/[^a-zA-Z0-9]/g, '')}.json`,
  );
}

function crashLegacy(fixture: ReturnType<typeof legacyFixture>, hook: string): void {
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

test('plan surfaces the pending move journal after a crash instead of failing on the target', () => {
  const fixture = legacyFixture();
  const { runtime, oldRoot, newRoot, proposal } = fixture;
  crashLegacy(fixture, 'beforeBindingPublish');
  expect(existsSync(join(newRoot, '.agent-docs'))).toBe(true);

  const replanned = planProjectMove(runtime, oldRoot, newRoot);
  expect(replanned.proposalId).toBe(proposal.proposalId);
  expect(replanned).toMatchObject({ oldRoot, newRoot, layout: 'legacy-project' });
});

test('plan rejects an invalid journal file in the moves registry', () => {
  const fixture = legacyFixture();
  const { runtime, oldRoot, newRoot } = fixture;
  mkdirSync(join(backupRegistryRoot(runtime.stateRoot), 'moves'), { recursive: true });
  writeFileSync(
    join(backupRegistryRoot(runtime.stateRoot), 'moves', 'corrupt.json'),
    `${JSON.stringify({ schemaVersion: 2 })}\n`,
  );
  expect(() => planProjectMove(runtime, oldRoot, newRoot)).toThrow(/Invalid project move journal/i);
});

test('plan rejects a pending journal whose proposal identity was tampered', () => {
  const fixture = legacyFixture();
  const { runtime, oldRoot, newRoot, proposal } = fixture;
  crashLegacy(fixture, 'beforeBindingPublish');
  const file = journalFile(runtime, proposal.proposalId);
  const journal = JSON.parse(readFileSync(file, 'utf8')) as { proposal: { sourceDigest: string } };
  journal.proposal.sourceDigest = '0'.repeat(64);
  writeFileSync(file, `${JSON.stringify(journal, null, 2)}\n`);

  expect(() => planProjectMove(runtime, oldRoot, newRoot)).toThrow(/identity/i);
});

test('re-applying a completed legacy move is idempotent and touches nothing', () => {
  const fixture = legacyFixture();
  const { runtime, oldRoot, newRoot, proposal } = fixture;
  expect(applyProjectMove(runtime, oldRoot, newRoot, proposal.proposalId)).toMatchObject({
    action: 'moved',
  });
  const targetLedger = join(newRoot, '.agent-docs', 'working', 'move-task', 'task.json');
  const before = readFileSync(targetLedger, 'utf8');

  expect(applyProjectMove(runtime, oldRoot, newRoot, proposal.proposalId)).toMatchObject({
    action: 'moved',
    proposalId: proposal.proposalId,
  });
  expect(readFileSync(targetLedger, 'utf8')).toBe(before);
  expect(existsSync(join(oldRoot, '.agent-docs'))).toBe(false);
  expect(readProjectBinding(runtime.stateRoot, oldRoot)).toBeUndefined();
  expect(readMoveJournal(runtime, proposal.proposalId)?.status).toBe('complete');
});

test('re-applying a completed central move is idempotent', () => {
  const root = mkdtempSync(join(tmpdir(), 'harnessmith-move-replay-central-'));
  roots.push(root);
  const runtime = harnessRuntime(root);
  const oldRoot = join(root, 'old-checkout');
  const newRoot = join(root, 'new-checkout');
  mkdirSync(oldRoot, { recursive: true });
  mkdirSync(newRoot, { recursive: true });
  initTask(runtime, {
    project: oldRoot,
    id: 'move-task',
    objective: 'Central replay',
    acceptance: ['Idempotent central replay'],
    nextAction: 'Reverify',
  });
  initializeCentralStore(runtime);
  const migration = planProjectMemoryMigration(runtime, oldRoot);
  applyProjectMemoryMigration(runtime, oldRoot, migration.proposalId);
  const proposal = planProjectMove(runtime, oldRoot, newRoot);
  applyProjectMove(runtime, oldRoot, newRoot, proposal.proposalId);

  expect(applyProjectMove(runtime, oldRoot, newRoot, proposal.proposalId)).toMatchObject({
    action: 'moved',
  });
  expect(resolveProjectMemoryContext(runtime, newRoot).resolution).toBe('bound');
  expect(readProjectBinding(runtime.stateRoot, oldRoot)).toBeUndefined();
});

test('a completed move refuses replay when the new binding was deleted', () => {
  const fixture = legacyFixture();
  const { runtime, oldRoot, newRoot, proposal } = fixture;
  applyProjectMove(runtime, oldRoot, newRoot, proposal.proposalId);
  rmSync(bindingPath(runtime.stateRoot, newRoot), { force: true });
  const targetLedger = join(newRoot, '.agent-docs', 'working', 'move-task', 'task.json');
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
  const fixture = legacyFixture();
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
  const fixture = legacyFixture();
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
  const fixture = legacyFixture();
  const { root, runtime, oldRoot, newRoot, proposal } = fixture;
  crashLegacy(fixture, 'beforeBindingPublish');
  expect(() =>
    applyProjectMove(runtime, oldRoot, join(root, 'other-checkout'), proposal.proposalId),
  ).toThrow(/roots/i);
  expect(readProjectBinding(runtime.stateRoot, newRoot)).toBeUndefined();
});

test('apply rejects a corrupt or misidentified move journal file', () => {
  const fixture = legacyFixture();
  const { runtime, oldRoot, newRoot, proposal } = fixture;
  const file = journalFile(runtime, proposal.proposalId);
  mkdirSync(join(backupRegistryRoot(runtime.stateRoot), 'moves'), { recursive: true });
  writeFileSync(file, `${JSON.stringify({ schemaVersion: 1, proposalId: proposal.proposalId })}\n`);
  expect(() => applyProjectMove(runtime, oldRoot, newRoot, proposal.proposalId)).toThrow(
    /Invalid project move journal/i,
  );

  rmSync(file, { force: true });
  crashLegacy(fixture, 'beforeBindingPublish');
  const journal = JSON.parse(readFileSync(file, 'utf8')) as { proposalId: string };
  writeFileSync(file, `${JSON.stringify({ ...journal, proposalId: 'sha256:other' }, null, 2)}\n`);
  expect(() => applyProjectMove(runtime, oldRoot, newRoot, proposal.proposalId)).toThrow(
    /Invalid project move journal/i,
  );
});
