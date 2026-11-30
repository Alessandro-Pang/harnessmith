import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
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
import lockfile from 'proper-lockfile';
import { onTestFinished, test } from 'vitest';
import { memoryCheck } from '../../commands/memory/memory.js';
import { checkpointTask, closeTask, initTask, taskStatus } from '../../commands/task/task.js';
import { updateAcceptance } from '../../commands/task/task-acceptance.js';
import { verifyAcceptance } from '../../commands/task/task-verification.js';
import { capturedIo, elementAt, harnessRuntime } from '../helpers/harness.js';
import { bindVerifier, exitZeroVerifier } from '../helpers/task-project.js';
import { resolveTaskRoot } from '../helpers/task-store.js';

function projectFixture(): { project: string; runtime: ReturnType<typeof harnessRuntime> } {
  const root = mkdtempSync(join(tmpdir(), 'harness-task-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const project = join(root, 'project');
  mkdirSync(project, { recursive: true });
  execFileSync('git', ['-C', project, 'init', '-q']);
  writeFileSync(join(project, 'verification.txt'), 'verification scope\n');
  return { project, runtime: harnessRuntime(root) };
}

function testEvidence(command = 'pnpm run test:harness', exitCode = 0): string {
  return JSON.stringify({ type: 'test', command, exitCode });
}

test('task initialization validates required fields and creates a queryable ledger', () => {
  const { project, runtime } = projectFixture();
  assert.throws(
    () => initTask(runtime, { project, acceptance: ['done'] }),
    /objective is required/,
  );
  assert.throws(() => initTask(runtime, { project, objective: 'Work' }), /acceptance criterion/);
  assert.throws(
    () => initTask(runtime, { project, id: '../escape', objective: 'Work', acceptance: ['done'] }),
    /Invalid task id/,
  );

  const task = initTask(
    runtime,
    {
      project,
      id: 'quality-gates',
      objective: 'Add quality gates',
      acceptance: ['Tests pass', 'Docs validate'],
      nextAction: 'Run tests',
    },
    capturedIo(),
  );
  assert.equal(task.status, 'in_progress');
  assert.equal(task.acceptance.length, 2);
  const memoryRoot = resolveTaskRoot(runtime, project);
  const progress = readFileSync(join(memoryRoot, 'working', task.id, 'progress.md'), 'utf8');
  const core = readFileSync(join(memoryRoot, 'core.md'), 'utf8');
  assert.match(progress, /^expires: \d{4}-\d{2}-\d{2}$/m);
  assert.match(progress, /^document-purpose: "Add quality gates"$/m);
  assert.match(progress, /^document-purpose-schema-version: 1$/m);
  assert.match(core, /memory:working\/quality-gates\/progress/);
  assert.doesNotThrow(() => memoryCheck(runtime, project, capturedIo()));
  const current = taskStatus({ project, id: task.id }, capturedIo(), runtime);
  assert.equal(Array.isArray(current), false);
  assert.equal(Array.isArray(current) ? undefined : current.id, task.id);
  const summaries = taskStatus({ project, json: true }, capturedIo(), runtime);
  assert.ok(Array.isArray(summaries));
  assert.equal(summaries.length, 1);
  assert.throws(
    () => initTask(runtime, { project, id: task.id, objective: 'Again', acceptance: ['done'] }),
    /already exists/,
  );
});

test('existing-task commands do not initialize memory when the task is absent', () => {
  const { project, runtime } = projectFixture();
  initTask(
    runtime,
    { project, id: 'seed', objective: 'Seed the central store', acceptance: ['done'] },
    capturedIo(),
  );
  const attempts = [
    () => checkpointTask({ project, id: 'missing', summary: 'No task' }, capturedIo(), runtime),
    () => closeTask({ project, id: 'missing', summary: 'No task' }, capturedIo(), runtime),
    () =>
      updateAcceptance(
        {
          project,
          id: 'missing',
          criterion: 'criterion-1',
          status: 'failed',
        },
        capturedIo(),
        runtime,
      ),
    () =>
      verifyAcceptance(
        {
          project,
          id: 'missing',
          criterion: 'criterion-1',
          type: 'file',
          file: 'verification.txt',
        },
        capturedIo(),
        runtime,
      ),
  ];

  for (const attempt of attempts) assert.throws(attempt, /Task does not exist: missing/);
  assert.equal(existsSync(join(project, '.agent-docs')), false);
});

test('task state transitions require valid statuses and acceptance evidence', () => {
  const { project, runtime } = projectFixture();
  initTask(
    runtime,
    { project, id: 'lifecycle', objective: 'Exercise lifecycle', acceptance: ['Verified'] },
    capturedIo(),
  );
  assert.throws(
    () =>
      checkpointTask(
        { project, id: 'lifecycle', summary: 'x', status: 'invalid' as never },
        capturedIo(),
        runtime,
      ),
    /Invalid task status/,
  );
  assert.throws(
    () =>
      checkpointTask(
        { project, id: 'lifecycle', summary: 'bypass', status: 'complete' },
        capturedIo(),
        runtime,
      ),
    /cannot close a task/,
  );
  const checkpointed = checkpointTask(
    {
      project,
      id: 'lifecycle',
      summary: 'Implementation complete',
      nextAction: 'Verify',
      evidence: [testEvidence('pnpm run test:unit')],
    },
    capturedIo(),
    runtime,
  );
  assert.equal(checkpointed.checkpoints.length, 1);
  assert.equal(checkpointed.nextAction, 'Verify');
  assert.throws(
    () => closeTask({ project, id: 'lifecycle', summary: 'Done' }, capturedIo(), runtime),
    /acceptance is not passed/,
  );
  assert.throws(
    () =>
      updateAcceptance(
        {
          project,
          id: 'lifecycle',
          criterion: 'criterion-1',
          status: 'passed',
        },
        capturedIo(),
        runtime,
      ),
    /cannot mark acceptance passed.*task verify/i,
  );
  assert.throws(
    () =>
      updateAcceptance(
        {
          project,
          id: 'lifecycle',
          criterion: 'missing',
          status: 'failed',
        },
        capturedIo(),
        runtime,
      ),
    /does not exist/,
  );
  bindVerifier(runtime, project, 'lifecycle', exitZeroVerifier(['verification.txt']));
  const accepted = verifyAcceptance(
    {
      project,
      id: 'lifecycle',
      criterion: 'criterion-1',
      type: 'test',
      command: process.execPath,
      args: ['-e', 'process.exit(0)'],
      scope: ['verification.txt'],
    },
    capturedIo(),
    runtime,
  );
  assert.equal(elementAt(accepted.acceptance, 0).status, 'passed');
  const proof = elementAt(elementAt(accepted.acceptance, 0).evidence, 0);
  assert.equal(proof.type, 'test');
  assert.equal(proof.producer, 'harness');
  assert.equal(proof.recordedAt, accepted.updated);
  assert.equal(proof.cwd, accepted.projectRoot);
  const closed = closeTask(
    { project, id: 'lifecycle', summary: 'All criteria verified' },
    capturedIo(),
    runtime,
  );
  assert.equal(closed.status, 'complete');
  assert.doesNotMatch(
    readFileSync(join(resolveTaskRoot(runtime, project), 'core.md'), 'utf8'),
    /memory:working\/lifecycle\/progress/,
  );
  assert.throws(
    () =>
      checkpointTask({ project, id: 'lifecycle', summary: 'late write' }, capturedIo(), runtime),
    /already closed/,
  );
  assert.throws(
    () =>
      updateAcceptance(
        {
          project,
          id: 'lifecycle',
          criterion: 'criterion-1',
          status: 'failed',
        },
        capturedIo(),
        runtime,
      ),
    /already closed/,
  );
});

test('blocked and superseded closures do not pretend acceptance passed', () => {
  const { project, runtime } = projectFixture();
  initTask(
    runtime,
    { project, id: 'blocked', objective: 'Blocked work', acceptance: ['External input'] },
    capturedIo(),
  );
  assert.throws(
    () =>
      closeTask(
        { project, id: 'blocked', summary: 'Waiting for access', status: 'blocked' },
        capturedIo(),
        runtime,
      ),
    /Blocked closure requires a next action/,
  );
  const blocked = closeTask(
    {
      project,
      id: 'blocked',
      summary: 'Waiting for access',
      status: 'blocked',
      nextAction: 'Obtain access and resume the task',
    },
    capturedIo(),
    runtime,
  );
  assert.equal(blocked.status, 'blocked');
  assert.equal(blocked.nextAction, 'Obtain access and resume the task');
  assert.equal(elementAt(blocked.acceptance, 0).status, 'pending');
  assert.throws(
    () =>
      closeTask(
        { project, id: 'blocked', summary: 'Invalid', status: 'in_progress' },
        capturedIo(),
        runtime,
      ),
    /Invalid closing status/,
  );
});

test('task initialization rejects blank acceptance criteria', () => {
  const { project, runtime } = projectFixture();
  assert.throws(
    () => initTask(runtime, { project, objective: 'Work', acceptance: ['  '] }),
    /must not be empty/,
  );
});

test('concurrent task updates fail instead of overwriting progress', () => {
  const { project, runtime } = projectFixture();
  initTask(
    runtime,
    { project, id: 'locked', objective: 'Serialize updates', acceptance: ['No lost writes'] },
    capturedIo(),
  );
  const release = lockfile.lockSync(join(resolveTaskRoot(runtime, project), 'working', 'locked'), {
    realpath: false,
  });
  try {
    assert.throws(
      () =>
        checkpointTask(
          { project, id: 'locked', summary: 'competing update' },
          capturedIo(),
          runtime,
        ),
      /another process/,
    );
  } finally {
    release();
  }
});

test('failed progress writes do not commit a task checkpoint', () => {
  const { project, runtime } = projectFixture();
  initTask(
    runtime,
    {
      project,
      id: 'atomic',
      objective: 'Keep task state consistent',
      acceptance: ['No partial write'],
    },
    capturedIo(),
  );
  const directory = join(resolveTaskRoot(runtime, project), 'working', 'atomic');
  const taskPath = join(directory, 'task.json');
  const progressPath = join(directory, 'progress.md');
  const before = readFileSync(taskPath, 'utf8');
  renameSync(progressPath, join(directory, 'progress.original.md'));
  mkdirSync(progressPath);

  assert.throws(
    () =>
      checkpointTask({ project, id: 'atomic', summary: 'must roll back' }, capturedIo(), runtime),
    /EISDIR|directory|regular non-symlink/i,
  );
  assert.equal(readFileSync(taskPath, 'utf8'), before);
});
