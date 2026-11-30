import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, test } from 'vitest';
import { capturedIo, first, harnessRuntime } from '../../../__tests__/helpers/harness.js';
import { bindVerifier } from '../../../__tests__/helpers/task-project.js';
import {
  commit,
  initVerificationTask,
  projectFixture,
  testVerifier,
} from '../../../__tests__/helpers/task-verification.js';
import { projectSnapshot } from '../../../lib/workspace/project-snapshot.js';
import { closeTask, taskStatus } from '../task.js';
import { verifyAcceptance } from '../task-verification.js';

test('task verify fails closed when a declared scope changes during command execution', () => {
  const { project, runtime } = projectFixture();
  const scope = join(project, 'scope.txt');
  writeFileSync(scope, 'before\n');
  initVerificationTask(project, runtime, 'changing-scope');
  const args = ['-e', `require('node:fs').writeFileSync(${JSON.stringify(scope)}, 'after\\n')`];
  bindVerifier(runtime, project, 'changing-scope', testVerifier(args, ['scope.txt']));

  assert.throws(
    () =>
      verifyAcceptance(
        {
          project,
          id: 'changing-scope',
          criterion: 'criterion-1',
          type: 'test',
          command: process.execPath,
          args,
          scope: ['scope.txt'],
        },
        capturedIo(),
        runtime,
      ),
    /scope changed while the command was running/,
  );
  const task = taskStatus({ project, id: 'changing-scope' }, capturedIo(), runtime);
  if (Array.isArray(task)) throw new Error('Expected one task');
  assert.equal(first(task.acceptance).status, 'failed');
});

test('task verify fails closed when the Git workspace changes outside the declared scope', () => {
  const { project, runtime } = projectFixture();
  const changed = join(project, 'changed-outside-scope.txt');
  writeFileSync(join(project, 'scope.txt'), 'stable\n');
  commit(project, 'stable verifier input');
  initVerificationTask(project, runtime, 'changing-workspace');
  const args = ['-e', `require('node:fs').writeFileSync(${JSON.stringify(changed)}, 'changed\\n')`];
  bindVerifier(runtime, project, 'changing-workspace', testVerifier(args, ['scope.txt']));

  assert.throws(
    () =>
      verifyAcceptance(
        {
          project,
          id: 'changing-workspace',
          criterion: 'criterion-1',
          type: 'test',
          command: process.execPath,
          args,
          scope: ['scope.txt'],
        },
        capturedIo(),
        runtime,
      ),
    /project workspace changed while the command was running/,
  );
});

test('file verification computes its own digest and close rechecks the artifact', () => {
  const { project, runtime } = projectFixture();
  const artifact = join(project, 'result.txt');
  writeFileSync(artifact, 'verified\n');
  initVerificationTask(project, runtime, 'file-proof');
  bindVerifier(runtime, project, 'file-proof', { kind: 'file', file: 'result.txt' });
  const verified = verifyAcceptance(
    {
      project,
      id: 'file-proof',
      criterion: 'criterion-1',
      type: 'file',
      file: 'result.txt',
    },
    capturedIo(),
    runtime,
  );
  assert.equal(first(verified.acceptance).status, 'passed');
  const evidence = first(first(verified.acceptance).evidence);
  assert.equal(evidence.producer, 'harness');
  if (evidence.type !== 'file') throw new Error('Expected file evidence');
  assert.match(evidence.artifactDigest, /^sha256:[0-9a-f]{64}$/);
  assert.deepEqual(evidence.verifier, { kind: 'file', file: 'result.txt' });

  writeFileSync(artifact, 'changed\n');
  assert.throws(
    () =>
      closeTask({ project, id: 'file-proof', summary: 'stale file proof' }, capturedIo(), runtime),
    /stale or non-passing evidence/,
  );
});

test('non-Git verification has a non-null workspace digest and detects scoped changes', () => {
  const root = mkdtempSync(join(tmpdir(), 'harness-task-verify-nongit-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const project = join(root, 'project');
  mkdirSync(project, { recursive: true });
  const runtime = harnessRuntime(root);
  writeFileSync(join(project, 'scope.txt'), 'before\n');
  assert.match(projectSnapshot(project).workspaceDigest || '', /^sha256:[0-9a-f]{64}$/);
  initVerificationTask(project, runtime, 'non-git-proof');
  bindVerifier(
    runtime,
    project,
    'non-git-proof',
    testVerifier(['-e', 'process.exit(0)'], ['scope.txt']),
  );
  verifyAcceptance(
    {
      project,
      id: 'non-git-proof',
      criterion: 'criterion-1',
      type: 'test',
      command: process.execPath,
      args: ['-e', 'process.exit(0)'],
      scope: ['scope.txt'],
    },
    capturedIo(),
    runtime,
  );
  writeFileSync(join(project, 'scope.txt'), 'after\n');
  assert.throws(
    () =>
      closeTask({ project, id: 'non-git-proof', summary: 'stale scope' }, capturedIo(), runtime),
    /stale or non-passing evidence/,
  );
});
