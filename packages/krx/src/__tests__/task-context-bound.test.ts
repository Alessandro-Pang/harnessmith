import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, test } from 'vitest';
import { taskStatus } from '../commands/task/task.js';
import { taskMemoryRoot, writableTaskContext } from '../commands/task/task-context.js';
import { readyTasks } from '../commands/task/task-dependencies.js';
import { checkpointTask } from '../commands/task/task-lifecycle.js';
import { centralProjectTaskRoot } from '../lib/memory/project/central-store.js';
import {
  centralProjectFixture,
  conflictingCentralProjectFixture,
} from './helpers/central-project-memory.js';
import { capturedIo, harnessRuntime } from './helpers/harness.js';

function unboundCheckout(): {
  root: string;
  project: string;
  runtime: ReturnType<typeof harnessRuntime>;
} {
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-task-unbound-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const project = join(root, 'project');
  mkdirSync(project, { recursive: true });
  return { root, project, runtime: harnessRuntime(root) };
}

/** Plant a checkout-local ledger that must never become a Task fallback source. */
function plantCheckoutLedger(project: string, id: string): string {
  const directory = join(project, '.agent-docs', 'working', id);
  mkdirSync(directory, { recursive: true });
  const path = join(directory, 'task.json');
  writeFileSync(path, '{ not a valid ledger');
  return path;
}

test('task status and ready fail closed without a central binding instead of reading checkout .agent-docs', () => {
  const { project, runtime } = unboundCheckout();
  const io = capturedIo();
  assert.throws(() => taskStatus({ project }, io, runtime), /bound central project identity/);
  assert.throws(
    () => taskStatus({ project, id: 'local-task' }, io, runtime),
    /bound central project identity/,
  );
  assert.throws(() => readyTasks({ project }, io, runtime), /bound central project identity/);
  assert.deepEqual(io.logs, []);
  assert.equal(existsSync(join(project, '.agent-docs')), false);
});

test('an occupied checkout projection is a conflict, never a Task store', () => {
  const { project, runtime } = unboundCheckout();
  plantCheckoutLedger(project, 'occupied-task');
  assert.throws(() => taskMemoryRoot(runtime, project), /conflict/);
  assert.throws(() => writableTaskContext(runtime, project), /conflict/);
  assert.throws(() => taskStatus({ project }, capturedIo(), runtime), /conflict/);
  assert.throws(() => readyTasks({ project }, capturedIo(), runtime), /conflict/);
});

test('task mutations require the bound central Task root before any ledger access', () => {
  const { project, runtime } = unboundCheckout();
  assert.throws(
    () =>
      checkpointTask(
        { project, id: 'mutation-task', summary: 'Attempted checkpoint' },
        capturedIo(),
        runtime,
      ),
    /bound central project identity/,
  );
  assert.throws(() => writableTaskContext(undefined, project), /require a runtime/);
});

test('a bound checkout resolves the independent central Task root, and a broken store stays fail-closed', () => {
  const fixture = centralProjectFixture();
  assert.equal(
    taskMemoryRoot(fixture.runtime, fixture.projectRoot),
    centralProjectTaskRoot(fixture.runtime, fixture.binding.projectId),
  );
  const writable = writableTaskContext(fixture.runtime, fixture.projectRoot);
  assert.equal(writable.projectId, fixture.binding.projectId);
  assert.equal(writable.memoryRoot, fixture.taskRoot);

  const conflicting = conflictingCentralProjectFixture();
  assert.throws(
    () => taskStatus({ project: conflicting.projectRoot }, capturedIo(), conflicting.runtime),
    /conflict/,
  );
  assert.throws(
    () => readyTasks({ project: conflicting.projectRoot }, capturedIo(), conflicting.runtime),
    /conflict/,
  );
});
