import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test } from 'vitest';
import { centralProjectFixture } from '../../../__tests__/helpers/central-project-memory.js';
import { capturedIo } from '../../../__tests__/helpers/harness.js';
import {
  bindVerifier,
  exitZeroVerifier,
  taskProjectFixture,
} from '../../../__tests__/helpers/task-project.js';
import { resolveTaskRoot } from '../../../__tests__/helpers/task-store.js';
import { runCli } from '../../../cli.js';
import { readTask, taskPath } from '../../../lib/task/task-store.js';
import { closeTask, initTask } from '../task.js';
import { dependTask, readyTasks } from '../task-dependencies.js';
import { verifyAcceptance } from '../task-verification.js';

function init(
  runtime: ReturnType<typeof taskProjectFixture>['runtime'],
  project: string,
  id: string,
) {
  return initTask(
    runtime,
    { project, id, objective: `Dependency ${id}`, acceptance: ['Done'] },
    capturedIo(),
  );
}

test('blockedBy rejects missing, self and duplicate dependencies fail-closed', () => {
  const { project, runtime } = taskProjectFixture();
  init(runtime, project, 'alpha');
  assert.throws(
    () => dependTask({ project, id: 'alpha', blockedBy: ['ghost'] }, capturedIo(), runtime),
    /dependency does not exist: ghost/,
  );
  assert.throws(
    () => dependTask({ project, id: 'alpha', blockedBy: ['alpha'] }, capturedIo(), runtime),
    /self-referential/,
  );
  init(runtime, project, 'beta');
  assert.throws(
    () => dependTask({ project, id: 'alpha', blockedBy: ['beta', 'beta'] }, capturedIo(), runtime),
    /Duplicate task dependency/,
  );
  const ledger = readTask(project, 'alpha', resolveTaskRoot(runtime, project)).value;
  expect(ledger.blockedBy).toEqual([]);
});

test('blockedBy rejects a dependency cycle anywhere behind the new edge', () => {
  const { project, runtime } = taskProjectFixture();
  init(runtime, project, 'a');
  init(runtime, project, 'b');
  init(runtime, project, 'c');
  dependTask({ project, id: 'b', blockedBy: ['a'] }, capturedIo(), runtime);
  dependTask({ project, id: 'c', blockedBy: ['b'] }, capturedIo(), runtime);
  // Closing the loop a -> c -> b -> a must fail.
  assert.throws(
    () => dependTask({ project, id: 'a', blockedBy: ['c'] }, capturedIo(), runtime),
    /cycle detected/,
  );
  expect(readTask(project, 'a', resolveTaskRoot(runtime, project)).value.blockedBy).toEqual([]);
});

test('blockedBy rejects a cross-project reference even when the ledger is structurally valid', () => {
  const { projectRoot, taskRoot: memoryRoot, binding, centralRuntime } = centralProjectFixture();
  initTask(
    centralRuntime,
    { project: projectRoot, id: 'local-task', objective: 'Local', acceptance: ['Done'] },
    capturedIo(),
  );
  const local = readTask(projectRoot, 'local-task', memoryRoot).value;
  const foreign = {
    ...local,
    id: 'foreign-task',
    projectId: `prj_${randomUUID()}`,
    blockedBy: [],
  };
  const foreignPath = taskPath(projectRoot, 'foreign-task', memoryRoot);
  mkdirSync(dirname(foreignPath), { recursive: true });
  writeFileSync(foreignPath, `${JSON.stringify(foreign, null, 2)}\n`);
  assert.throws(
    () =>
      dependTask(
        { project: projectRoot, id: 'local-task', blockedBy: ['foreign-task'] },
        capturedIo(),
        centralRuntime,
      ),
    /crosses project identity/,
  );
  expect(readTask(projectRoot, 'local-task', memoryRoot).value.blockedBy).toEqual([]);
  expect(binding.projectId).toBe(local.projectId);
});

test('init accepts blockedBy and ready is a pure read-only derived query', () => {
  const { project, runtime } = taskProjectFixture();
  init(runtime, project, 'blocker');
  initTask(
    runtime,
    {
      project,
      id: 'dependent',
      objective: 'Wait for blocker',
      acceptance: ['Done'],
      blockedBy: ['blocker'],
    },
    capturedIo(),
  );
  const memoryRoot = resolveTaskRoot(runtime, project);
  const snapshot = () =>
    ['blocker', 'dependent'].map((id) =>
      readFileSync(join(memoryRoot, 'working', id, 'task.json'), 'utf8'),
    );
  const before = snapshot();

  const ready = readyTasks({ project, json: true }, capturedIo(), runtime);
  expect(ready.map((task) => task.id)).toEqual(['blocker']);
  // No writes, no status change, no auto-start.
  expect(snapshot()).toEqual(before);
  expect(readTask(project, 'dependent', memoryRoot).value.status).toBe('in_progress');

  // Complete the blocker through the mechanical gate; the dependent becomes ready.
  bindVerifier(runtime, project, 'blocker', exitZeroVerifier(['verification.txt']));
  verifyAcceptance({ project, id: 'blocker', criterion: 'criterion-1' }, capturedIo(), runtime);
  closeTask({ project, id: 'blocker', summary: 'Done' }, capturedIo(), runtime);
  const readyAfter = readyTasks({ project, json: true }, capturedIo(), runtime);
  expect(readyAfter.map((task) => task.id)).toEqual(['dependent']);
  expect(readTask(project, 'dependent', memoryRoot).value.status).toBe('in_progress');
  expect(readTask(project, 'dependent', memoryRoot).value.blockedBy).toEqual(['blocker']);
});

test('depend clears dependencies with an empty list and ready reflects it', () => {
  const { project, runtime } = taskProjectFixture();
  init(runtime, project, 'upstream');
  initTask(
    runtime,
    {
      project,
      id: 'downstream',
      objective: 'Downstream',
      acceptance: ['Done'],
      blockedBy: ['upstream'],
    },
    capturedIo(),
  );
  expect(readyTasks({ project }, capturedIo(), runtime).map((task) => task.id)).toEqual([
    'upstream',
  ]);
  dependTask({ project, id: 'downstream', blockedBy: [] }, capturedIo(), runtime);
  expect(
    readTask(project, 'downstream', resolveTaskRoot(runtime, project)).value.blockedBy,
  ).toEqual([]);
  const ready = readyTasks({ project }, capturedIo(), runtime).map((task) => task.id);
  expect(ready).toContain('downstream');
});

test('task depend and task ready are registered CLI commands with fail-closed validation', () => {
  const { project, runtime } = taskProjectFixture();
  const run = (args: string[]) => {
    const io = capturedIo();
    const code = runCli(args, { runtime, io });
    return { code, io };
  };
  expect(
    run([
      'task',
      'init',
      '--project',
      project,
      '--id',
      'cli-blocker',
      '--objective',
      'B',
      '--accept',
      'Done',
    ]).code,
  ).toBe(0);
  expect(
    run([
      'task',
      'init',
      '--project',
      project,
      '--id',
      'cli-dependent',
      '--objective',
      'D',
      '--accept',
      'Done',
      '--blocked-by',
      'cli-blocker',
    ]).code,
  ).toBe(0);
  const readyBefore = run(['task', 'ready', '--project', project, '--json']);
  expect(readyBefore.code).toBe(0);
  expect(JSON.parse(readyBefore.io.logs.join('\n')).map((task: { id: string }) => task.id)).toEqual(
    ['cli-blocker'],
  );
  expect(() =>
    run(['task', 'depend', '--project', project, '--id', 'cli-dependent', '--blocked-by', 'ghost']),
  ).toThrow(/dependency does not exist/);
  const cleared = run(['task', 'depend', '--project', project, '--id', 'cli-dependent', '--json']);
  expect(cleared.code).toBe(0);
  const readyAfter = run(['task', 'ready', '--project', project, '--json']);
  expect(
    JSON.parse(readyAfter.io.logs.join('\n')).map((task: { id: string }) => task.id),
  ).toContain('cli-dependent');
});
