import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, test } from 'vitest';
import { capturedIo, harnessRuntime } from '../../../__tests__/helpers/harness.js';
import { bindVerifier, exitZeroVerifier } from '../../../__tests__/helpers/task-project.js';
import { resolveTaskRoot } from '../../../__tests__/helpers/task-store.js';
import { maximumMemoryDocumentBytes } from '../../../lib/memory/core/memory-path.js';
import { checkpointTask, closeTask, initTask, taskStatus } from '../task.js';
import { updateAcceptance } from '../task-acceptance.js';
import { verifyAcceptance } from '../task-verification.js';

function projectFixture(): { project: string; runtime: ReturnType<typeof harnessRuntime> } {
  const root = mkdtempSync(join(tmpdir(), 'harness-task-record-boundary-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const project = join(root, 'project');
  mkdirSync(project, { recursive: true });
  execFileSync('git', ['-C', project, 'init', '-q']);
  writeFileSync(join(project, 'verification.txt'), 'verification scope\n');
  return { project, runtime: harnessRuntime(root) };
}

function verifyTest(runtime: ReturnType<typeof harnessRuntime>, project: string, id: string) {
  bindVerifier(runtime, project, id, exitZeroVerifier(['verification.txt']));
  return verifyAcceptance(
    {
      project,
      id,
      criterion: 'criterion-1',
      type: 'test',
      command: process.execPath,
      args: ['-e', 'process.exit(0)'],
      scope: ['verification.txt'],
    },
    capturedIo(),
    runtime,
  );
}

test('external evidence scans decoded JSON values before persistence', () => {
  const { project, runtime } = projectFixture();
  initTask(
    runtime,
    { project, id: 'escaped-secret', objective: 'Reject escaped secrets', acceptance: ['Proof'] },
    capturedIo(),
  );
  const decodedSecret = ['gh', 'p_', 'A'.repeat(24)].join('');
  const encodedEvidence =
    '{"type":"observation","tool":"human","result":"\\u0067hp_AAAAAAAAAAAAAAAAAAAAAAAA"}';

  assert.throws(
    () =>
      updateAcceptance(
        {
          project,
          id: 'escaped-secret',
          criterion: 'criterion-1',
          status: 'inconclusive',
          evidence: [encodedEvidence],
        },
        capturedIo(),
        runtime,
      ),
    /secret material/i,
  );
  const taskPath = join(
    resolveTaskRoot(runtime, project),
    'working',
    'escaped-secret',
    'task.json',
  );
  assert.equal(readFileSync(taskPath, 'utf8').includes(decodedSecret), false);
});

test('task status rejects a symlinked secret-bearing task record without reading its target', () => {
  const { project, runtime } = projectFixture();
  const created = initTask(
    runtime,
    { project, id: 'symlinked-task', objective: 'Reject task symlinks', acceptance: ['Safe'] },
    capturedIo(),
  );
  const taskFile = join(resolveTaskRoot(runtime, project), 'working', created.id, 'task.json');
  const outside = `${project}-outside-task.json`;
  onTestFinished(() => rmSync(outside, { force: true }));
  const secret = ['ghp', '_', 'Q'.repeat(24)].join('');
  writeFileSync(outside, `{${secret}}\n`);
  rmSync(taskFile);
  symlinkSync(outside, taskFile, 'file');

  let message = '';
  try {
    taskStatus({ project, id: created.id }, capturedIo(), runtime);
  } catch (error) {
    message = error instanceof Error ? error.message : String(error);
  }
  assert.match(message, /regular non-symlink|symbolic link|task ledger read failed/i);
  assert.doesNotMatch(message, new RegExp(secret));
});

test('task checkpoint rejects a symlinked secret-bearing progress record', () => {
  const { project, runtime } = projectFixture();
  const created = initTask(
    runtime,
    {
      project,
      id: 'symlinked-progress',
      objective: 'Reject progress symlinks',
      acceptance: ['Safe'],
    },
    capturedIo(),
  );
  const progress = join(resolveTaskRoot(runtime, project), 'working', created.id, 'progress.md');
  const outside = `${project}-outside-progress.md`;
  onTestFinished(() => rmSync(outside, { force: true }));
  const secret = ['ghp', '_', 'R'.repeat(24)].join('');
  writeFileSync(outside, `---\ntitle: [${secret}\n---\n`);
  rmSync(progress);
  symlinkSync(outside, progress, 'file');

  let message = '';
  try {
    checkpointTask(
      { project, id: created.id, summary: 'Must fail safely.' },
      capturedIo(),
      runtime,
    );
  } catch (error) {
    message = error instanceof Error ? error.message : String(error);
  }
  assert.match(message, /regular non-symlink|symbolic link|task progress read failed/i);
  assert.doesNotMatch(message, new RegExp(secret));
});

test('task and progress reads enforce bounded regular-file limits', () => {
  const taskFixture = projectFixture();
  const task = initTask(
    taskFixture.runtime,
    {
      project: taskFixture.project,
      id: 'oversized-task',
      objective: 'Bound task reads',
      acceptance: ['Safe'],
    },
    capturedIo(),
  );
  truncateSync(
    join(
      resolveTaskRoot(taskFixture.runtime, taskFixture.project),
      'working',
      task.id,
      'task.json',
    ),
    maximumMemoryDocumentBytes + 1,
  );
  assert.throws(
    () =>
      taskStatus({ project: taskFixture.project, id: task.id }, capturedIo(), taskFixture.runtime),
    /exceeds .* bytes|byte (?:budget|limit)/i,
  );

  const progressFixture = projectFixture();
  const progressTask = initTask(
    progressFixture.runtime,
    {
      project: progressFixture.project,
      id: 'oversized-progress',
      objective: 'Bound progress reads',
      acceptance: ['Safe'],
    },
    capturedIo(),
  );
  truncateSync(
    join(
      resolveTaskRoot(progressFixture.runtime, progressFixture.project),
      'working',
      progressTask.id,
      'progress.md',
    ),
    maximumMemoryDocumentBytes + 1,
  );
  assert.throws(
    () =>
      checkpointTask(
        { project: progressFixture.project, id: progressTask.id, summary: 'Must fail safely.' },
        capturedIo(),
        progressFixture.runtime,
      ),
    /exceeds .* bytes|byte (?:budget|limit)/i,
  );
});

test('task records reject duplicate acceptance identifiers that cannot be addressed safely', () => {
  const { project, runtime } = projectFixture();
  const created = initTask(
    runtime,
    {
      project,
      id: 'duplicate-criteria',
      objective: 'Reject ambiguous criteria',
      acceptance: ['First', 'Second'],
    },
    capturedIo(),
  );
  const path = join(resolveTaskRoot(runtime, project), 'working', created.id, 'task.json');
  writeFileSync(
    path,
    `${JSON.stringify(
      {
        ...created,
        acceptance: created.acceptance.map((criterion) => ({
          ...criterion,
          id: 'duplicate',
          evidence: [],
        })),
      },
      null,
      2,
    )}\n`,
  );

  assert.throws(
    () => taskStatus({ project, id: created.id }, capturedIo(), runtime),
    /duplicate acceptance criterion id: duplicate/i,
  );
});

test('task records accept a project-root alias and normalize it to the active root', () => {
  const sandbox = mkdtempSync(join(tmpdir(), 'harness-task-root-alias-'));
  onTestFinished(() => rmSync(sandbox, { recursive: true, force: true }));
  const project = join(sandbox, 'project');
  const alias = join(sandbox, 'project-alias');
  mkdirSync(project);
  symlinkSync(project, alias, process.platform === 'win32' ? 'junction' : 'dir');
  const runtime = harnessRuntime(sandbox);
  const created = initTask(
    runtime,
    { project, id: 'root-alias', objective: 'Resume through an alias', acceptance: ['Proof'] },
    capturedIo(),
  );
  const path = join(resolveTaskRoot(runtime, project), 'working', created.id, 'task.json');
  const stored = JSON.parse(readFileSync(path, 'utf8'));
  stored.projectRoot = alias;
  writeFileSync(path, `${JSON.stringify(stored, null, 2)}\n`);

  const loaded = taskStatus({ project, id: created.id }, capturedIo(), runtime);
  if (Array.isArray(loaded)) throw new Error('Expected one task');
  assert.equal(loaded.projectRoot, realpathSync.native(project));
});

test('task records reject a project root copied from another directory', () => {
  const sandbox = mkdtempSync(join(tmpdir(), 'harness-task-root-copy-'));
  onTestFinished(() => rmSync(sandbox, { recursive: true, force: true }));
  const project = join(sandbox, 'project');
  const copiedRoot = join(sandbox, 'copied-project');
  mkdirSync(project);
  mkdirSync(copiedRoot);
  const runtime = harnessRuntime(sandbox);
  const created = initTask(
    runtime,
    { project, id: 'copied-root', objective: 'Reject copied roots', acceptance: ['Proof'] },
    capturedIo(),
  );
  const path = join(resolveTaskRoot(runtime, project), 'working', created.id, 'task.json');
  const stored = JSON.parse(readFileSync(path, 'utf8'));
  stored.projectRoot = copiedRoot;
  writeFileSync(path, `${JSON.stringify(stored, null, 2)}\n`);

  assert.throws(
    () => taskStatus({ project, id: created.id }, capturedIo(), runtime),
    /projectRoot .* does not match/i,
  );
});

test('mechanical evidence accepts a cwd alias for the same project root', () => {
  const { project, runtime } = projectFixture();
  const alias = `${project}-alias`;
  onTestFinished(() => rmSync(alias, { recursive: true, force: true }));
  symlinkSync(project, alias, process.platform === 'win32' ? 'junction' : 'dir');
  initTask(
    runtime,
    { project, id: 'cwd-alias', objective: 'Accept equivalent cwd', acceptance: ['Proof'] },
    capturedIo(),
  );
  const verified = verifyTest(runtime, project, 'cwd-alias');
  const path = join(resolveTaskRoot(runtime, project), 'working', verified.id, 'task.json');
  const stored = JSON.parse(readFileSync(path, 'utf8'));
  stored.acceptance[0].evidence[0].cwd = alias;
  writeFileSync(path, `${JSON.stringify(stored, null, 2)}\n`);

  assert.equal(
    closeTask({ project, id: verified.id, summary: 'Equivalent proof' }, capturedIo(), runtime)
      .status,
    'complete',
  );
});

test('mechanical evidence rejects a cwd copied from another directory', () => {
  const { project, runtime } = projectFixture();
  const copiedRoot = `${project}-copy`;
  onTestFinished(() => rmSync(copiedRoot, { recursive: true, force: true }));
  mkdirSync(copiedRoot);
  initTask(
    runtime,
    { project, id: 'cwd-copy', objective: 'Reject copied cwd', acceptance: ['Proof'] },
    capturedIo(),
  );
  const verified = verifyTest(runtime, project, 'cwd-copy');
  const path = join(resolveTaskRoot(runtime, project), 'working', verified.id, 'task.json');
  const stored = JSON.parse(readFileSync(path, 'utf8'));
  stored.acceptance[0].evidence[0].cwd = copiedRoot;
  writeFileSync(path, `${JSON.stringify(stored, null, 2)}\n`);

  assert.throws(
    () => closeTask({ project, id: verified.id, summary: 'Copied proof' }, capturedIo(), runtime),
    /stale or non-passing evidence/i,
  );
});
