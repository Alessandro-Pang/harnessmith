import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import { capturedIo, first } from '../../../__tests__/helpers/harness.js';
import { bindVerifier } from '../../../__tests__/helpers/task-project.js';
import {
  initVerificationTask,
  projectFixture,
  testVerifier,
} from '../../../__tests__/helpers/task-verification.js';
import { runCli } from '../../../cli.js';
import { taskStatus } from '../task.js';
import { updateAcceptance } from '../task-acceptance.js';
import { verifyAcceptance } from '../task-verification.js';

test('passed rejects caller-reported command, digest, and observation evidence', () => {
  const { project, runtime } = projectFixture();
  initVerificationTask(project, runtime, 'reject-reported');
  const accept = (evidence: Record<string, unknown>) =>
    updateAcceptance(
      {
        project,
        id: 'reject-reported',
        criterion: 'criterion-1',
        status: 'passed',
        evidence: [JSON.stringify(evidence)],
      },
      capturedIo(),
      runtime,
    );

  assert.throws(
    () => accept({ type: 'test', command: 'true', exitCode: 0 }),
    /task verify|does not support passed/,
  );
  assert.throws(
    () =>
      accept({
        type: 'file',
        reference: 'missing.txt',
        artifactDigest: `sha256:${'0'.repeat(64)}`,
      }),
    /task verify|does not support passed/,
  );
  assert.throws(
    () => accept({ type: 'observation', tool: 'human', result: 'looks good' }),
    /task verify|does not support passed/,
  );
});

test('task verify executes the pre-bound command and records harness-produced proof', () => {
  const { project, runtime } = projectFixture();
  writeFileSync(join(project, 'scope.txt'), 'stable\n');
  initVerificationTask(project, runtime, 'command-proof');
  const verifier = testVerifier(['-e', 'process.stdout.write("verified")'], ['scope.txt']);
  bindVerifier(runtime, project, 'command-proof', verifier);
  const verified = verifyAcceptance(
    {
      project,
      id: 'command-proof',
      criterion: 'criterion-1',
      type: 'test',
      command: process.execPath,
      args: ['-e', 'process.stdout.write("verified")'],
      scope: ['scope.txt'],
    },
    capturedIo(),
    runtime,
  );

  assert.equal(first(verified.acceptance).status, 'passed');
  const evidence = first(first(verified.acceptance).evidence);
  assert.equal(evidence.type, 'test');
  assert.equal(evidence.producer, 'harness');
  assert.equal(evidence.taskId, 'command-proof');
  assert.equal(evidence.criterionId, 'criterion-1');
  if (evidence.type !== 'test') throw new Error('Expected test evidence');
  assert.equal(evidence.exitCode, 0);
  assert.deepEqual(evidence.args, ['-e', 'process.stdout.write("verified")']);
  assert.match(evidence.outputDigest || '', /^sha256:[0-9a-f]{64}$/);
  assert.deepEqual(
    evidence.scopeDigests.map(({ path }) => path),
    ['scope.txt'],
  );
  assert.deepEqual(evidence.verifier, verifier);
  assert.equal(evidence.workspaceId, verified.workspaceId);
});

test('task verify runs the pre-bound verifier even when the caller omits command fields', () => {
  const { project, runtime } = projectFixture();
  writeFileSync(join(project, 'scope.txt'), 'stable\n');
  initVerificationTask(project, runtime, 'omitted-fields');
  bindVerifier(
    runtime,
    project,
    'omitted-fields',
    testVerifier(['-e', 'process.exit(0)'], ['scope.txt']),
  );
  const verified = verifyAcceptance(
    { project, id: 'omitted-fields', criterion: 'criterion-1' },
    capturedIo(),
    runtime,
  );
  assert.equal(first(verified.acceptance).status, 'passed');
});

test('task verify CLI accepts executable args and explicit freshness scopes', () => {
  const { project, runtime } = projectFixture();
  writeFileSync(join(project, 'scope.txt'), 'stable\n');
  assert.equal(
    runCli(
      [
        'task',
        'init',
        '--project',
        project,
        '--id',
        'cli-proof',
        '--objective',
        'Verify from CLI',
        '--accept',
        'Tests pass',
      ],
      { runtime, io: capturedIo() },
    ),
    0,
  );
  assert.equal(
    runCli(
      [
        'task',
        'accept',
        '--project',
        project,
        '--id',
        'cli-proof',
        '--criterion',
        'criterion-1',
        '--verifier',
        JSON.stringify(testVerifier(['-e', 'process.exit(0)'], ['scope.txt'])),
      ],
      { runtime, io: capturedIo() },
    ),
    0,
  );
  assert.equal(
    runCli(
      [
        'task',
        'verify',
        '--project',
        project,
        '--id',
        'cli-proof',
        '--criterion',
        'criterion-1',
        '--type',
        'test',
        '--command',
        process.execPath,
        '--arg',
        '-e',
        '--arg',
        'process.exit(0)',
        '--scope',
        'scope.txt',
      ],
      { runtime, io: capturedIo() },
    ),
    0,
  );
  const task = taskStatus({ project, id: 'cli-proof' }, capturedIo(), runtime);
  if (Array.isArray(task)) throw new Error('Expected one task');
  assert.equal(first(task.acceptance).status, 'passed');
});

test('task verify persists a mechanically captured failing exit code without passing', () => {
  const { project, runtime } = projectFixture();
  writeFileSync(join(project, 'scope.txt'), 'stable\n');
  initVerificationTask(project, runtime, 'failed-command');
  bindVerifier(
    runtime,
    project,
    'failed-command',
    testVerifier(['-e', 'process.exit(3)'], ['scope.txt'], 'command'),
  );

  assert.throws(
    () =>
      verifyAcceptance(
        {
          project,
          id: 'failed-command',
          criterion: 'criterion-1',
          type: 'command',
          command: process.execPath,
          args: ['-e', 'process.exit(3)'],
          scope: ['scope.txt'],
        },
        capturedIo(),
        runtime,
      ),
    /exit code 3/,
  );
  const task = taskStatus({ project, id: 'failed-command' }, capturedIo(), runtime);
  if (Array.isArray(task)) throw new Error('Expected one task');
  assert.equal(first(task.acceptance).status, 'failed');
  const evidence = first(first(task.acceptance).evidence);
  assert.equal(evidence.producer, 'harness');
  if (evidence.type !== 'command') throw new Error('Expected command evidence');
  assert.equal(evidence.exitCode, 3);
});

test('pre-binding rejects empty scopes before any command with side effects can run', () => {
  const { project, runtime } = projectFixture();
  initVerificationTask(project, runtime, 'preflight-scope');
  const marker = join(project, 'must-not-exist');

  assert.throws(
    () =>
      bindVerifier(
        runtime,
        project,
        'preflight-scope',
        testVerifier(
          ['-e', `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'ran')`],
          [],
          'command',
        ),
      ),
    /non-empty array/,
  );
  assert.equal(existsSync(marker), false);
});

test('task verify rejects high-confidence secret material before execution or persistence', () => {
  const { project, runtime } = projectFixture();
  writeFileSync(join(project, 'scope.txt'), 'stable\n');
  initVerificationTask(project, runtime, 'secret-argv');
  bindVerifier(
    runtime,
    project,
    'secret-argv',
    testVerifier(['-e', 'process.exit(0)'], ['scope.txt'], 'command'),
  );
  const marker = join(project, 'must-not-run-secret');
  const fakeCredential = `Bearer ${'A'.repeat(24)}`;

  assert.throws(
    () =>
      verifyAcceptance({
        project,
        id: 'secret-argv',
        criterion: 'criterion-1',
        type: 'command',
        command: process.execPath,
        args: [
          '-e',
          `require('node:fs').writeFileSync(${JSON.stringify(marker)}, process.argv[1])`,
          fakeCredential,
        ],
        scope: ['scope.txt'],
      }),
    /secret material/i,
  );
  assert.equal(existsSync(marker), false);
  const task = taskStatus({ project, id: 'secret-argv' }, capturedIo(), runtime);
  if (Array.isArray(task)) throw new Error('Expected one task');
  assert.equal(JSON.stringify(task).includes(fakeCredential), false);
});

test('caller-reported Task evidence rejects high-confidence secret material before persistence', () => {
  const { project, runtime } = projectFixture();
  initVerificationTask(project, runtime, 'secret-external');
  const fakeCredential = `Bearer ${'C'.repeat(24)}`;

  assert.throws(
    () =>
      updateAcceptance({
        project,
        id: 'secret-external',
        criterion: 'criterion-1',
        status: 'inconclusive',
        evidence: [
          JSON.stringify({ type: 'test', command: `curl -H ${fakeCredential}`, exitCode: 0 }),
        ],
      }),
    /secret material/i,
  );
  const task = taskStatus({ project, id: 'secret-external' }, capturedIo(), runtime);
  if (Array.isArray(task)) throw new Error('Expected one task');
  assert.equal(JSON.stringify(task).includes(fakeCredential), false);
});

test('verification scopes reject case variants of Harness metadata directories', () => {
  const { project, runtime } = projectFixture();
  initVerificationTask(project, runtime, 'metadata-case');
  bindVerifier(
    runtime,
    project,
    'metadata-case',
    testVerifier(['-e', 'process.exit(0)'], ['.GIT/config']),
  );

  assert.throws(
    () =>
      verifyAcceptance(
        {
          project,
          id: 'metadata-case',
          criterion: 'criterion-1',
          type: 'test',
          command: process.execPath,
          args: ['-e', 'process.exit(0)'],
          scope: ['.GIT/config'],
        },
        capturedIo(),
        runtime,
      ),
    /targets harness metadata/i,
  );
});

test('command output digest includes stderr even when the command succeeds', () => {
  const { project, runtime } = projectFixture();
  writeFileSync(join(project, 'scope.txt'), 'stable\n');
  initVerificationTask(project, runtime, 'stderr-one');
  initVerificationTask(project, runtime, 'stderr-two');

  const verify = (id: string, message: string) => {
    const args = ['-e', `process.stderr.write(${JSON.stringify(message)})`];
    bindVerifier(runtime, project, id, testVerifier(args, ['scope.txt']));
    return first(
      first(
        verifyAcceptance(
          {
            project,
            id,
            criterion: 'criterion-1',
            type: 'test',
            command: process.execPath,
            args,
            scope: ['scope.txt'],
          },
          capturedIo(),
          runtime,
        ).acceptance,
      ).evidence,
    );
  };
  const firstEvidence = verify('stderr-one', 'one');
  const secondEvidence = verify('stderr-two', 'two');
  if (firstEvidence.type !== 'test' || secondEvidence.type !== 'test') {
    throw new Error('Expected test evidence');
  }
  assert.notEqual(firstEvidence.outputDigest, secondEvidence.outputDigest);
});
