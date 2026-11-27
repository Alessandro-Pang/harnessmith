import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  symlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { initTask } from '../commands/task/task.js';
import { initializeCentralStore } from '../lib/memory/central-store.js';
import { resolveProjectMemoryContext } from '../lib/memory/project-memory-context.js';
import {
  applyProjectMemoryMigration,
  planProjectMemoryMigration,
} from '../lib/project/project-memory-migration.js';
import {
  createProjectProjection,
  projectProjectionStatus,
  removeProjectProjection,
} from '../lib/project/project-projection.js';
import { harnessRuntime } from './helpers/harness.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function centralFixture({ keepLegacy = false }: { keepLegacy?: boolean } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'harnessmith-projection-recovery-'));
  roots.push(root);
  const runtime = harnessRuntime(root);
  const projectRoot = join(root, 'checkout');
  mkdirSync(projectRoot, { recursive: true });
  initTask(runtime, {
    project: projectRoot,
    id: 'projection-task',
    objective: 'Recover projection crashes',
    acceptance: ['Never treat a missing link as valid'],
    nextAction: 'Verify projection',
  });
  initializeCentralStore(runtime);
  const migration = planProjectMemoryMigration(runtime, projectRoot);
  applyProjectMemoryMigration(runtime, projectRoot, migration.proposalId);
  const target = resolveProjectMemoryContext(runtime, projectRoot).memoryRoot;
  if (!keepLegacy) {
    renameSync(join(projectRoot, '.agent-docs'), join(projectRoot, '.agent-docs.legacy-backup'));
  }
  return { root, runtime, projectRoot, target, link: join(projectRoot, '.agent-docs') };
}

test('create recovers a crash that left the link without a projection record', () => {
  const { runtime, projectRoot, target, link } = centralFixture();
  symlinkSync(target, link, 'dir');

  const created = createProjectProjection(runtime, projectRoot);
  expect(created).toMatchObject({ action: 'created', valid: true, targetPath: target });
  expect(lstatSync(link).isSymbolicLink()).toBe(true);
  expect(projectProjectionStatus(runtime, projectRoot)).toMatchObject({
    valid: true,
    hasRecord: true,
  });
  expect(resolveProjectMemoryContext(runtime, projectRoot).resolution).toBe('bound');
});

test('create cleans orphaned projection temp links left by a crash', () => {
  const { root, runtime, projectRoot, target } = centralFixture();
  const orphan = join(projectRoot, '.agent-docs.projection-crashed');
  symlinkSync(target, orphan, 'dir');
  const foreign = join(projectRoot, '.agent-docs.projection-foreign');
  const other = join(root, 'other-target');
  mkdirSync(other, { recursive: true });
  symlinkSync(other, foreign, 'dir');

  expect(createProjectProjection(runtime, projectRoot)).toMatchObject({ action: 'created' });
  expect(existsSync(orphan)).toBe(false);
  expect(lstatSync(foreign).isSymbolicLink()).toBe(true);
});

test('create refuses a legacy Memory directory instead of reporting unchanged valid', () => {
  const { runtime, projectRoot, link } = centralFixture({ keepLegacy: true });
  expect(() => createProjectProjection(runtime, projectRoot)).toThrow(/legacy|occupied|exists/i);
  expect(lstatSync(link).isDirectory()).toBe(true);
  expect(lstatSync(link).isSymbolicLink()).toBe(false);
  expect(existsSync(join(link, 'working', 'projection-task', 'task.json'))).toBe(true);
});

test('status never treats a missing link or a legacy directory as a valid projection', () => {
  const missing = centralFixture();
  expect(projectProjectionStatus(missing.runtime, missing.projectRoot)).toMatchObject({
    valid: false,
    hasRecord: false,
  });
  const legacy = centralFixture({ keepLegacy: true });
  expect(projectProjectionStatus(legacy.runtime, legacy.projectRoot).valid).toBe(false);

  createProjectProjection(missing.runtime, missing.projectRoot);
  expect(projectProjectionStatus(missing.runtime, missing.projectRoot).valid).toBe(true);
});

test('remove refuses a legacy directory and cleans an orphaned projection record', () => {
  const legacy = centralFixture({ keepLegacy: true });
  expect(() => removeProjectProjection(legacy.runtime, legacy.projectRoot)).toThrow(
    /identity|legacy/i,
  );
  expect(lstatSync(legacy.link).isDirectory()).toBe(true);

  const crashed = centralFixture();
  createProjectProjection(crashed.runtime, crashed.projectRoot);
  rmSync(crashed.link);
  expect(projectProjectionStatus(crashed.runtime, crashed.projectRoot).hasRecord).toBe(true);
  const removed = removeProjectProjection(crashed.runtime, crashed.projectRoot);
  expect(removed.valid).toBe(true);
  expect(projectProjectionStatus(crashed.runtime, crashed.projectRoot)).toMatchObject({
    valid: false,
    hasRecord: false,
  });
  expect(existsSync(join(crashed.target, 'working', 'projection-task', 'task.json'))).toBe(true);
});
