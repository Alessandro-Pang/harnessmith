import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { initTask } from '../commands/task/task.js';
import { initializeCentralStore } from '../lib/memory/central-store.js';
import { bindingPath, readProjectBinding } from '../lib/memory/project-registry-files.js';
import { initializeProjectMemory } from '../lib/project/project-memory.js';
import {
  applyProjectMemoryMigration,
  planProjectMemoryMigration,
  rollbackProjectMemoryMigration,
} from '../lib/project/project-memory-migration.js';
import { harnessRuntime } from './helpers/harness.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'harnessmith-migration-recovery-'));
  roots.push(root);
  const runtime = harnessRuntime(root);
  const projectRoot = join(root, 'checkout');
  mkdirSync(projectRoot, { recursive: true });
  initializeProjectMemory(runtime, projectRoot);
  initTask(runtime, {
    project: projectRoot,
    id: 'recovery-task',
    objective: 'Keep migration recovery deterministic',
    acceptance: ['Recover without republishing legacy data'],
    nextAction: 'Verify recovery',
  });
  initializeCentralStore(runtime);
  return { root, runtime, projectRoot };
}

function migratedFixture() {
  const base = fixture();
  const proposal = planProjectMemoryMigration(base.runtime, base.projectRoot);
  applyProjectMemoryMigration(base.runtime, base.projectRoot, proposal.proposalId);
  return { ...base, proposal };
}

test('apply is idempotent once the migration journal is complete', () => {
  const { runtime, projectRoot, proposal } = migratedFixture();
  const again = applyProjectMemoryMigration(runtime, projectRoot, proposal.proposalId);
  expect(again).toMatchObject({ action: 'migrated', proposalId: proposal.proposalId });
  expect(readProjectBinding(runtime.stateRoot, projectRoot)?.memoryLayout).toBe('central');
  expect(existsSync(join(proposal.targetMemoryRoot, 'working', 'recovery-task', 'task.json'))).toBe(
    true,
  );
});

test('apply fails closed when central was deleted after a complete journal and the binding was reset', () => {
  const { runtime, projectRoot, proposal } = migratedFixture();
  rmSync(proposal.targetMemoryRoot, { recursive: true, force: true });
  const binding = readProjectBinding(runtime.stateRoot, projectRoot);
  if (!binding) throw new Error('Expected binding');
  writeFileSync(
    bindingPath(runtime.stateRoot, projectRoot),
    `${JSON.stringify({ ...binding, memoryLayout: 'legacy' }, null, 2)}\n`,
  );

  expect(() => applyProjectMemoryMigration(runtime, projectRoot, proposal.proposalId)).toThrow(
    /missing|central/i,
  );
  expect(existsSync(proposal.targetMemoryRoot)).toBe(false);
});

test('apply fails closed without recreating an empty central root when central was deleted', () => {
  const { runtime, projectRoot, proposal } = migratedFixture();
  rmSync(proposal.targetMemoryRoot, { recursive: true, force: true });

  expect(() => applyProjectMemoryMigration(runtime, projectRoot, proposal.proposalId)).toThrow(
    /missing|central/i,
  );
  expect(existsSync(proposal.targetMemoryRoot)).toBe(false);
  expect(readProjectBinding(runtime.stateRoot, projectRoot)?.memoryLayout).toBe('central');
});

test('rollback refuses when the legacy tree is missing and keeps central untouched', () => {
  const { root, runtime, projectRoot, proposal } = migratedFixture();
  renameSync(join(projectRoot, '.agent-docs'), join(root, 'legacy-away'));

  expect(() => rollbackProjectMemoryMigration(runtime, projectRoot, proposal.proposalId)).toThrow(
    /legacy/i,
  );
  expect(existsSync(proposal.targetMemoryRoot)).toBe(true);
  expect(readProjectBinding(runtime.stateRoot, projectRoot)?.memoryLayout).toBe('central');
});

test('rollback refuses when the legacy tree drifted after migration and keeps central untouched', () => {
  const { runtime, projectRoot, proposal } = migratedFixture();
  writeFileSync(join(projectRoot, '.agent-docs', 'drift.txt'), 'Legacy drift after migration.\n');

  expect(() => rollbackProjectMemoryMigration(runtime, projectRoot, proposal.proposalId)).toThrow(
    /legacy/i,
  );
  expect(existsSync(proposal.targetMemoryRoot)).toBe(true);
  expect(existsSync(join(proposal.targetMemoryRoot, 'working', 'recovery-task', 'task.json'))).toBe(
    true,
  );
  expect(readProjectBinding(runtime.stateRoot, projectRoot)?.memoryLayout).toBe('central');
});
