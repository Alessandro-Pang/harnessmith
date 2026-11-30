import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import {
  centralProjectFixture,
  conflictingCentralProjectFixture,
} from '../../../__tests__/helpers/central-project-memory.js';
import { capturedIo, first } from '../../../__tests__/helpers/harness.js';
import { bindVerifier } from '../../../__tests__/helpers/task-project.js';
import { readTask, taskPath } from '../../../lib/task/task-store.js';
import { checkpointTask, closeTask, initTask, taskStatus } from '../task.js';
import { updateAcceptance } from '../task-acceptance.js';
import { verifyAcceptance } from '../task-verification.js';

test('initTask writes ledger, progress, and core into the central context root only', () => {
  const { centralRuntime, projectRoot, taskRoot: memoryRoot } = centralProjectFixture();
  const created = initTask(
    centralRuntime,
    {
      project: projectRoot,
      id: 'central-init-task',
      objective: 'Initialize inside the resolved memory root',
      acceptance: ['Central write'],
      nextAction: 'Continue centrally',
    },
    capturedIo(),
  );
  expect(created.projectRoot).toBe(projectRoot);
  expect(existsSync(taskPath(projectRoot, created.id, memoryRoot))).toBe(true);
  expect(existsSync(join(memoryRoot, 'working', created.id, 'progress.md'))).toBe(true);
  expect(readFileSync(join(memoryRoot, 'core.md'), 'utf8')).toContain(
    'memory:working/central-init-task/progress',
  );
  expect(existsSync(join(projectRoot, '.agent-docs'))).toBe(false);
  expect(readTask(projectRoot, created.id, memoryRoot).value.id).toBe(created.id);
});

test('checkpoint, status, acceptance, verification, and closure stay in the central root', () => {
  const { centralRuntime, projectRoot, taskRoot: memoryRoot } = centralProjectFixture();
  initTask(
    centralRuntime,
    {
      project: projectRoot,
      id: 'central-lifecycle-task',
      objective: 'Run the task lifecycle inside the central root',
      acceptance: ['Verified centrally'],
    },
    capturedIo(),
  );
  const legacyCoreBefore = existsSync(join(projectRoot, '.agent-docs'));
  expect(legacyCoreBefore).toBe(false);
  writeFileSync(join(projectRoot, 'scope.txt'), 'stable\n');

  const checkpointed = checkpointTask(
    {
      project: projectRoot,
      id: 'central-lifecycle-task',
      summary: 'Progressed inside the central root',
      nextAction: 'Verify centrally',
    },
    capturedIo(),
    centralRuntime,
  );
  expect(checkpointed.checkpoints).toHaveLength(1);

  const listed = taskStatus({ project: projectRoot }, capturedIo(), centralRuntime);
  expect(Array.isArray(listed)).toBe(true);
  expect((listed as Array<{ id: string }>).map((task) => task.id)).toContain(
    'central-lifecycle-task',
  );
  const single = taskStatus(
    { project: projectRoot, id: 'central-lifecycle-task' },
    capturedIo(),
    centralRuntime,
  );
  expect((single as { id: string }).id).toBe('central-lifecycle-task');

  const accepted = updateAcceptance(
    {
      project: projectRoot,
      id: 'central-lifecycle-task',
      criterion: 'criterion-1',
      status: 'inconclusive',
    },
    capturedIo(),
    centralRuntime,
  );
  expect(first(accepted.acceptance).status).toBe('inconclusive');

  bindVerifier(centralRuntime, projectRoot, 'central-lifecycle-task', {
    kind: 'test',
    command: process.execPath,
    args: ['-e', 'process.stdout.write("verified")'],
    scopes: ['scope.txt'],
  });
  const verified = verifyAcceptance(
    {
      project: projectRoot,
      id: 'central-lifecycle-task',
      criterion: 'criterion-1',
      type: 'test',
      command: process.execPath,
      args: ['-e', 'process.stdout.write("verified")'],
      scope: ['scope.txt'],
    },
    capturedIo(),
    centralRuntime,
  );
  expect(first(verified.acceptance).status).toBe('passed');
  const evidence = first(first(verified.acceptance).evidence);
  expect(evidence.cwd).toBe(projectRoot);

  const closed = closeTask(
    {
      project: projectRoot,
      id: 'central-lifecycle-task',
      status: 'complete',
      summary: 'Closed with central mechanical evidence',
    },
    capturedIo(),
    centralRuntime,
  );
  expect(closed.status).toBe('complete');

  const ledgerPath = taskPath(projectRoot, 'central-lifecycle-task', memoryRoot);
  const ledger = JSON.parse(readFileSync(ledgerPath, 'utf8')) as { status: string };
  expect(ledger.status).toBe('complete');
  expect(
    readFileSync(join(memoryRoot, 'working', 'central-lifecycle-task', 'progress.md'), 'utf8'),
  ).toContain('Progressed inside the central root');
  expect(readFileSync(join(memoryRoot, 'core.md'), 'utf8')).not.toContain(
    'memory:working/central-lifecycle-task/progress',
  );
  expect(existsSync(join(projectRoot, '.agent-docs'))).toBe(false);
});

test('mutating task commands fail closed on a conflicting central context without legacy writes', () => {
  const { centralRuntime, projectRoot } = conflictingCentralProjectFixture();
  const options = { project: projectRoot, id: 'missing-store-task' };
  assert.throws(
    () =>
      initTask(
        centralRuntime,
        { ...options, objective: 'Must not fall back', acceptance: ['Safe'] },
        capturedIo(),
      ),
    /conflict/i,
  );
  assert.throws(
    () =>
      checkpointTask({ ...options, summary: 'Must not fall back' }, capturedIo(), centralRuntime),
    /conflict/i,
  );
  assert.throws(
    () =>
      closeTask(
        { ...options, status: 'blocked', summary: 'Must not fall back', nextAction: 'resolve' },
        capturedIo(),
        centralRuntime,
      ),
    /conflict/i,
  );
  assert.throws(
    () =>
      updateAcceptance(
        { ...options, criterion: 'criterion-1', status: 'inconclusive' },
        capturedIo(),
        centralRuntime,
      ),
    /conflict/i,
  );
  assert.throws(
    () =>
      verifyAcceptance(
        { ...options, criterion: 'criterion-1', type: 'test', command: process.execPath },
        capturedIo(),
        centralRuntime,
      ),
    /conflict/i,
  );
  expect(existsSync(join(projectRoot, '.agent-docs', 'working'))).toBe(false);
});
