import {
  chmodSync,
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
import { initializeCentralStore } from '../lib/memory/central-store.js';
import { ensureProjectBinding } from '../lib/memory/project-binding.js';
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
import { readMoveJournal } from '../lib/project/project-move-journal.js';
import { centralProjectFixture } from './helpers/central-project-memory.js';
import { clearFixtureLocks, crashInChild, moveCrashCode } from './helpers/crash-recovery.js';
import { harnessRuntime } from './helpers/harness.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function legacyFixture() {
  const root = mkdtempSync(join(tmpdir(), 'harnessmith-move-negative-'));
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

function crash(fixture: ReturnType<typeof legacyFixture>, hook: string, extra: string[] = []) {
  const { root, runtime, oldRoot, newRoot, proposal } = fixture;
  const exit = crashInChild(moveCrashCode(), [root, oldRoot, newRoot, proposal.proposalId, hook]);
  expect(exit).toBe(9);
  clearFixtureLocks(root, [
    oldRoot,
    newRoot,
    join(oldRoot, '.agent-docs'),
    join(newRoot, '.agent-docs'),
    backupRegistryRoot(runtime.stateRoot),
    ...extra,
  ]);
}

function ledger(root: string): string {
  return join(root, '.agent-docs', 'working', 'move-task', 'task.json');
}

test('legacy and central moves reject source drift introduced after planning', () => {
  const legacy = legacyFixture();
  expect(() =>
    applyProjectMove(legacy.runtime, legacy.oldRoot, legacy.newRoot, legacy.proposal.proposalId, {
      beforeRebase: () => {
        writeFileSync(join(legacy.oldRoot, '.agent-docs', 'drift.txt'), 'Drift.\n');
      },
    }),
  ).toThrow(/source changed/i);
  expect(readProjectBinding(legacy.runtime.stateRoot, legacy.newRoot)).toBeUndefined();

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

test('legacy move rejects a foreign Task and tolerates an orphan working directory', () => {
  const foreign = legacyFixture();
  const foreignDir = join(foreign.oldRoot, '.agent-docs', 'working', 'foreign-task');
  mkdirSync(foreignDir, { recursive: true });
  writeFileSync(
    join(foreignDir, 'task.json'),
    readFileSync(ledger(foreign.oldRoot), 'utf8').replace(
      `"projectRoot": "${foreign.oldRoot}"`,
      `"projectRoot": "${join(foreign.root, 'elsewhere')}"`,
    ),
  );
  const foreignPlan = planProjectMove(foreign.runtime, foreign.oldRoot, foreign.newRoot);
  expect(() =>
    applyProjectMove(foreign.runtime, foreign.oldRoot, foreign.newRoot, foreignPlan.proposalId),
  ).toThrow(/checkout identity/i);

  const orphan = legacyFixture();
  mkdirSync(join(orphan.oldRoot, '.agent-docs', 'working', 'orphan-dir'), { recursive: true });
  const fresh = planProjectMove(orphan.runtime, orphan.oldRoot, orphan.newRoot);
  expect(
    applyProjectMove(orphan.runtime, orphan.oldRoot, orphan.newRoot, fresh.proposalId),
  ).toMatchObject({ action: 'moved' });
});

test('legacy move fails closed on a malformed Task ledger', () => {
  const fixture = legacyFixture();
  const { runtime, oldRoot, newRoot } = fixture;
  writeFileSync(ledger(oldRoot), '{ not valid json');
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

test('legacy move failure after quarantine restores source, bindings, and claimed target', () => {
  const fixture = legacyFixture();
  const { runtime, oldRoot, newRoot, proposal } = fixture;
  const before = readFileSync(ledger(oldRoot), 'utf8');

  expect(() =>
    applyProjectMove(runtime, oldRoot, newRoot, proposal.proposalId, {
      afterSourceQuarantine: () => {
        throw new Error('Injected post-quarantine failure');
      },
    }),
  ).toThrow(/post-quarantine/i);
  expect(readFileSync(ledger(oldRoot), 'utf8')).toBe(before);
  expect(readProjectBinding(runtime.stateRoot, oldRoot)?.projectRoot).toBe(oldRoot);
  expect(readProjectBinding(runtime.stateRoot, newRoot)).toBeUndefined();
  expect(existsSync(join(newRoot, '.agent-docs'))).toBe(false);
  expect(readMoveJournal(runtime, proposal.proposalId)?.status).toBe('failed');
});

test('legacy move rollback reports incomplete recovery and keeps tampered target bytes', () => {
  const fixture = legacyFixture();
  const { runtime, oldRoot, newRoot, proposal } = fixture;
  const tampered = join(newRoot, '.agent-docs', 'working', 'move-task', 'task.json');

  expect(() =>
    applyProjectMove(runtime, oldRoot, newRoot, proposal.proposalId, {
      beforeBindingPublish: () => {
        writeFileSync(tampered, 'Tampered claimed bytes.\n');
        mkdirSync(bindingPath(runtime.stateRoot, newRoot), { recursive: true });
      },
    }),
  ).toThrow(/rollback was incomplete/i);
  expect(readFileSync(tampered, 'utf8')).toBe('Tampered claimed bytes.\n');
  expect(readProjectBinding(runtime.stateRoot, oldRoot)?.projectRoot).toBe(oldRoot);
  expect(existsSync(ledger(oldRoot))).toBe(true);
});

test('apply without a binding or with a stale proposal fails closed', () => {
  const fixture = legacyFixture();
  const { runtime, oldRoot, newRoot, proposal } = fixture;
  writeFileSync(join(oldRoot, '.agent-docs', 'drift.txt'), 'Drift after plan.\n');
  expect(() => applyProjectMove(runtime, oldRoot, newRoot, proposal.proposalId)).toThrow(/stale/i);

  rmSync(bindingPath(runtime.stateRoot, oldRoot), { force: true });
  expect(() => applyProjectMove(runtime, oldRoot, newRoot, proposal.proposalId)).toThrow(
    /existing binding/i,
  );
});

test('recovery restores a displaced source from an intact quarantine', () => {
  const fixture = legacyFixture();
  const { runtime, oldRoot, newRoot, proposal } = fixture;
  crash(fixture, 'beforeBindingPublish');
  const quarantinePath = join(
    oldRoot,
    `.agent-docs.move-quarantine-${proposal.proposalId.replace(/[^a-zA-Z0-9]/g, '')}`,
  );
  renameSync(join(oldRoot, '.agent-docs'), quarantinePath);

  expect(applyProjectMove(runtime, oldRoot, newRoot, proposal.proposalId)).toMatchObject({
    action: 'moved',
  });
  expect(existsSync(join(oldRoot, '.agent-docs'))).toBe(false);
  expect(readProjectBinding(runtime.stateRoot, newRoot)?.projectRoot).toBe(newRoot);
  expect(readMoveJournal(runtime, proposal.proposalId)?.status).toBe('complete');
});

test('recovery re-quarantines a verified source restored after a completed move crash', () => {
  const fixture = legacyFixture();
  const { runtime, oldRoot, newRoot, proposal } = fixture;
  crash(fixture, 'afterSourceQuarantine');
  const quarantinePath = join(
    oldRoot,
    `.agent-docs.move-quarantine-${proposal.proposalId.replace(/[^a-zA-Z0-9]/g, '')}`,
  );
  renameSync(quarantinePath, join(oldRoot, '.agent-docs'));

  expect(applyProjectMove(runtime, oldRoot, newRoot, proposal.proposalId)).toMatchObject({
    action: 'moved',
  });
  expect(existsSync(join(oldRoot, '.agent-docs'))).toBe(false);
  expect(existsSync(quarantinePath)).toBe(false);
  expect(readMoveJournal(runtime, proposal.proposalId)?.status).toBe('complete');
});

test('legacy move rejects a binding that appeared after planning', () => {
  const fixture = legacyFixture();
  const { runtime, oldRoot, newRoot, proposal } = fixture;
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
  ).toThrow(/already has a binding/i);
  expect(existsSync(join(newRoot, '.agent-docs'))).toBe(false);
  expect(existsSync(ledger(oldRoot))).toBe(true);
});

test('legacy move without a working tree completes', () => {
  const root = mkdtempSync(join(tmpdir(), 'harnessmith-move-noworking-'));
  roots.push(root);
  const runtime = harnessRuntime(root);
  const oldRoot = join(root, 'old-checkout');
  const newRoot = join(root, 'new-checkout');
  mkdirSync(oldRoot, { recursive: true });
  mkdirSync(newRoot, { recursive: true });
  initializeProjectMemory(runtime, oldRoot);
  const proposal = planProjectMove(runtime, oldRoot, newRoot);
  expect(applyProjectMove(runtime, oldRoot, newRoot, proposal.proposalId)).toMatchObject({
    action: 'moved',
  });
  expect(existsSync(join(newRoot, '.agent-docs', 'core.md'))).toBe(true);
});

test('central move tolerates orphan working directories and rejects malformed ledgers', () => {
  const orphan = centralFixture();
  mkdirSync(join(orphan.centralRoot, 'working', 'orphan-dir'), { recursive: true });
  const orphanPlan = planProjectMove(orphan.runtime, orphan.oldRoot, orphan.newRoot);
  expect(
    applyProjectMove(orphan.runtime, orphan.oldRoot, orphan.newRoot, orphanPlan.proposalId),
  ).toMatchObject({ action: 'moved' });

  const malformed = centralFixture();
  const badDir = join(malformed.centralRoot, 'working', 'bad-task');
  mkdirSync(badDir, { recursive: true });
  writeFileSync(join(badDir, 'task.json'), '{ not json');
  const badPlan = planProjectMove(malformed.runtime, malformed.oldRoot, malformed.newRoot);
  expect(() =>
    applyProjectMove(malformed.runtime, malformed.oldRoot, malformed.newRoot, badPlan.proposalId),
  ).toThrow(/JSON/i);
  expect(readProjectBinding(malformed.runtime.stateRoot, malformed.newRoot)).toBeUndefined();
});

test('legacy rollback aggregates a failed source restore without deleting the quarantine', () => {
  const fixture = legacyFixture();
  const { runtime, oldRoot, newRoot, proposal } = fixture;
  const quarantinePath = join(
    oldRoot,
    `.agent-docs.move-quarantine-${proposal.proposalId.replace(/[^a-zA-Z0-9]/g, '')}`,
  );
  try {
    expect(() =>
      applyProjectMove(runtime, oldRoot, newRoot, proposal.proposalId, {
        afterSourceQuarantine: () => {
          chmodSync(oldRoot, 0o500);
          throw new Error('Injected failure with unwritable source parent');
        },
      }),
    ).toThrow(/incomplete|rollback|cleanup/i);
    expect(existsSync(quarantinePath)).toBe(true);
    expect(existsSync(join(oldRoot, '.agent-docs'))).toBe(false);
  } finally {
    chmodSync(oldRoot, 0o700);
  }
});

test('legacy rollback reports an unwritable registry as incomplete recovery', () => {
  const fixture = legacyFixture();
  const { runtime, oldRoot, newRoot, proposal } = fixture;
  const bindingsDir = join(backupRegistryRoot(runtime.stateRoot), 'bindings');
  try {
    expect(() =>
      applyProjectMove(runtime, oldRoot, newRoot, proposal.proposalId, {
        afterSourceQuarantine: () => {
          chmodSync(bindingsDir, 0o500);
          throw new Error('Injected failure with unwritable registry');
        },
      }),
    ).toThrow(/rollback was incomplete/i);
    expect(existsSync(ledger(oldRoot))).toBe(true);
    expect(readMoveJournal(runtime, proposal.proposalId)?.status).toBe('failed');
  } finally {
    chmodSync(bindingsDir, 0o700);
  }
});

test('plan rejects conflict contexts, missing targets, and bound targets', () => {
  const conflict = centralProjectFixture();
  rmSync(conflict.memoryRoot, { recursive: true, force: true });
  const conflictTarget = join(conflict.root, 'conflict-target');
  mkdirSync(conflictTarget, { recursive: true });
  expect(() =>
    planProjectMove(conflict.centralRuntime, conflict.projectRoot, conflictTarget),
  ).toThrow(/valid project Memory context/i);

  const fixture = legacyFixture();
  const { root, runtime, oldRoot, newRoot } = fixture;
  expect(() => planProjectMove(runtime, oldRoot, join(root, 'missing-target'))).toThrow(
    /existing directory/i,
  );
  ensureProjectBinding({ stateRoot: runtime.stateRoot, projectRoot: newRoot, remoteUrls: [] });
  expect(() => planProjectMove(runtime, oldRoot, newRoot)).toThrow(/already has a binding/i);
});
