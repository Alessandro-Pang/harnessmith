import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { harnessRuntime } from '../../../../__tests__/helpers/harness.js';
import { initTask } from '../../../../commands/task/task.js';
import {
  createProjectProjection,
  projectProjectionStatus,
  removeProjectProjection,
} from '../../../project/project-projection.js';
import { resolveProjectMemoryContext } from '../project-memory-context.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function centralFixture({ occupied = false }: { occupied?: boolean } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-projection-recovery-'));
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
  const target = resolveProjectMemoryContext(runtime, projectRoot).memoryRoot;
  const link = join(projectRoot, '.agent-docs');
  if (occupied) {
    mkdirSync(link, { recursive: true });
    writeFileSync(join(link, 'core.md'), '# occupied old content\n');
  }
  return { root, runtime, projectRoot, target, link };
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

test('create refuses an occupied directory instead of reporting unchanged valid', () => {
  const { runtime, projectRoot, link } = centralFixture({ occupied: true });
  expect(() => createProjectProjection(runtime, projectRoot)).toThrow(/occupied/i);
  expect(lstatSync(link).isDirectory()).toBe(true);
  expect(lstatSync(link).isSymbolicLink()).toBe(false);
});

test('status never treats a missing link or an occupied directory as a valid projection', () => {
  const missing = centralFixture();
  expect(projectProjectionStatus(missing.runtime, missing.projectRoot)).toMatchObject({
    valid: false,
    hasRecord: false,
  });
  const occupied = centralFixture({ occupied: true });
  expect(projectProjectionStatus(occupied.runtime, occupied.projectRoot).valid).toBe(false);

  createProjectProjection(missing.runtime, missing.projectRoot);
  expect(projectProjectionStatus(missing.runtime, missing.projectRoot).valid).toBe(true);
});

test('remove refuses an occupied directory and cleans an orphaned projection record', () => {
  const occupied = centralFixture({ occupied: true });
  expect(() => removeProjectProjection(occupied.runtime, occupied.projectRoot)).toThrow(
    /occupied/i,
  );
  expect(lstatSync(occupied.link).isDirectory()).toBe(true);

  const crashed = centralFixture();
  createProjectProjection(crashed.runtime, crashed.projectRoot);
  unlinkSync(crashed.link);
  expect(projectProjectionStatus(crashed.runtime, crashed.projectRoot).hasRecord).toBe(true);
  const removed = removeProjectProjection(crashed.runtime, crashed.projectRoot);
  expect(removed.valid).toBe(true);
  expect(projectProjectionStatus(crashed.runtime, crashed.projectRoot)).toMatchObject({
    valid: false,
    hasRecord: false,
  });
  expect(
    existsSync(join(crashed.target, '..', 'tasks', 'working', 'projection-task', 'task.json')),
  ).toBe(true);
});
