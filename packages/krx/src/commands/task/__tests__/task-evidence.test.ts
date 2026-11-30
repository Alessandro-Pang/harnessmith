import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, test } from 'vitest';
import { capturedIo, first, harnessRuntime } from '../../../__tests__/helpers/harness.js';
import {
  bindVerifier,
  commitTaskProject as commit,
  exitZeroVerifier,
  taskProjectFixture as projectFixture,
} from '../../../__tests__/helpers/task-project.js';
import { resolveTaskRoot } from '../../../__tests__/helpers/task-store.js';
import { closeTask, initTask, taskStatus } from '../task.js';
import { updateAcceptance } from '../task-acceptance.js';
import { verifyAcceptance } from '../task-verification.js';

function testEvidence(command = 'pnpm run test:harness', exitCode = 0): string {
  return JSON.stringify({ type: 'test', command, exitCode });
}

function verifyTest(
  runtime: ReturnType<typeof harnessRuntime>,
  project: string,
  id: string,
  scope = 'verification.txt',
) {
  bindVerifier(runtime, project, id, exitZeroVerifier([scope]));
  return verifyAcceptance(
    {
      project,
      id,
      criterion: 'criterion-1',
      type: 'test',
      command: process.execPath,
      args: ['-e', 'process.exit(0)'],
      scope: [scope],
    },
    capturedIo(),
    runtime,
  );
}

test('acceptance rejects unstructured or non-passing evidence', () => {
  const { project, runtime } = projectFixture();
  initTask(
    runtime,
    { project, id: 'typed-evidence', objective: 'Require typed evidence', acceptance: ['Tests'] },
    capturedIo(),
  );

  assert.throws(
    () =>
      updateAcceptance(
        {
          project,
          id: 'typed-evidence',
          criterion: 'criterion-1',
          status: 'inconclusive',
          evidence: ['test:any-string'],
        },
        capturedIo(),
        runtime,
      ),
    /JSON object/,
  );
  assert.throws(
    () =>
      updateAcceptance(
        {
          project,
          id: 'typed-evidence',
          criterion: 'criterion-1',
          status: 'passed',
          evidence: [testEvidence('pnpm test', 1)],
        },
        capturedIo(),
        runtime,
      ),
    /cannot mark acceptance passed.*task verify/i,
  );
});

test('external typed evidence is validated and stored only as inconclusive', () => {
  const { project, runtime } = projectFixture();
  initTask(
    runtime,
    { project, id: 'evidence-shapes', objective: 'Validate evidence', acceptance: ['Proof'] },
    capturedIo(),
  );
  const accept = (evidence: Record<string, unknown>) =>
    updateAcceptance(
      {
        project,
        id: 'evidence-shapes',
        criterion: 'criterion-1',
        status: 'inconclusive',
        evidence: [JSON.stringify(evidence)],
      },
      capturedIo(),
      runtime,
    );

  assert.throws(() => accept([] as unknown as Record<string, unknown>), /JSON object/);
  assert.throws(
    () => accept({ type: 'test', command: 'test', exitCode: 0, injected: true }),
    /Unsupported evidence fields/,
  );
  assert.throws(() => accept({ type: 'test', command: '', exitCode: 0 }), /non-empty string/);
  assert.throws(() => accept({ type: 'test', command: 'test', exitCode: -1 }), /non-negative/);
  assert.throws(
    () => accept({ type: 'file', reference: 'report', artifactDigest: 'sha256:bad' }),
    /artifactDigest/,
  );
  assert.throws(
    () => accept({ type: 'legacy', reference: 'old' }),
    /Legacy evidence is not supported/,
  );
  assert.throws(() => accept({ type: 'unknown' }), /Unsupported evidence type/);

  const artifact = accept({
    type: 'diff',
    reference: 'git-diff',
    artifactDigest: `sha256:${'a'.repeat(64)}`,
  });
  assert.equal(first(artifact.acceptance).evidence.at(-1)?.type, 'diff');
  assert.equal(first(artifact.acceptance).evidence.at(-1)?.producer, 'external');
  assert.equal(first(artifact.acceptance).status, 'inconclusive');
  const observed = accept({
    type: 'browser',
    tool: 'browser-runner',
    result: 'verified output',
    host: 'local-test-host',
  });
  assert.equal(first(observed.acceptance).evidence.at(-1)?.type, 'browser');
  assert.equal(first(observed.acceptance).evidence.at(-1)?.producer, 'external');
  assert.equal(first(observed.acceptance).status, 'inconclusive');
});

test('mechanical evidence cannot be copied across task ledgers', () => {
  const { project, runtime } = projectFixture();
  initTask(
    runtime,
    { project, id: 'source-task', objective: 'Produce proof', acceptance: ['Proof'] },
    capturedIo(),
  );
  initTask(
    runtime,
    { project, id: 'target-task', objective: 'Consume proof', acceptance: ['Proof'] },
    capturedIo(),
  );
  bindVerifier(runtime, project, 'target-task', exitZeroVerifier(['verification.txt']));
  const source = verifyTest(runtime, project, 'source-task');
  const targetPath = join(resolveTaskRoot(runtime, project), 'working', 'target-task', 'task.json');
  const target = JSON.parse(readFileSync(targetPath, 'utf8'));
  target.acceptance[0].status = 'passed';
  target.acceptance[0].evidence = [first(first(source.acceptance).evidence)];
  writeFileSync(targetPath, `${JSON.stringify(target, null, 2)}\n`);

  assert.throws(
    () => closeTask({ project, id: 'target-task', summary: 'copied proof' }, capturedIo(), runtime),
    /stale or non-passing evidence/,
  );
});

test('close rejects evidence recorded at an older HEAD and reports baseline drift', () => {
  const { project, runtime } = projectFixture();
  writeFileSync(join(project, 'work.txt'), 'baseline\n');
  const baselineHead = commit(project, 'baseline');
  const task = initTask(
    runtime,
    { project, id: 'head-drift', objective: 'Verify current revision', acceptance: ['Tests'] },
    capturedIo(),
  );
  assert.equal(task.baseline.head, baselineHead);
  verifyTest(runtime, project, 'head-drift', 'work.txt');
  const freshIo = capturedIo();
  taskStatus({ project, id: 'head-drift', json: true }, freshIo, runtime);
  assert.equal(JSON.parse(first(freshIo.logs)).acceptance[0].stale, false);
  writeFileSync(join(project, 'work.txt'), 'changed\n');
  const currentHead = commit(project, 'change revision');

  const statusIo = capturedIo();
  taskStatus({ project, id: 'head-drift', json: true }, statusIo, runtime);
  const summary = JSON.parse(first(statusIo.logs));
  assert.equal(summary.baselineDrift.head, true);
  assert.equal(summary.baselineDrift.currentHead, currentHead);
  assert.equal(summary.acceptance[0].status, 'passed');
  assert.equal(summary.acceptance[0].stale, true);
  const humanStatusIo = capturedIo();
  taskStatus({ project, id: 'head-drift' }, humanStatusIo, runtime);
  assert.match(humanStatusIo.logs.join('\n'), /Baseline drift: head/);
  assert.match(humanStatusIo.logs.join('\n'), /criterion-1 \| passed \| stale/);
  assert.throws(
    () =>
      closeTask(
        { project, id: 'head-drift', summary: 'Stale verification' },
        capturedIo(),
        runtime,
      ),
    /stale or non-passing evidence: criterion-1/,
  );

  verifyTest(runtime, project, 'head-drift', 'work.txt');
  assert.equal(
    closeTask({ project, id: 'head-drift', summary: 'Current verification' }, capturedIo(), runtime)
      .status,
    'complete',
  );
});

test('close rejects evidence after uncommitted workspace content changes', () => {
  const { project, runtime } = projectFixture();
  writeFileSync(join(project, 'work.txt'), 'baseline\n');
  commit(project, 'baseline');
  initTask(
    runtime,
    {
      project,
      id: 'workspace-drift',
      objective: 'Verify exact workspace state',
      acceptance: ['Tests'],
    },
    capturedIo(),
  );
  const accepted = verifyTest(runtime, project, 'workspace-drift', 'work.txt');
  assert.match(
    first(first(accepted.acceptance).evidence).workspaceDigest || '',
    /^sha256:[0-9a-f]{64}$/,
  );

  writeFileSync(join(project, 'work.txt'), 'changed but not committed\n');
  assert.throws(
    () =>
      closeTask(
        { project, id: 'workspace-drift', summary: 'Stale workspace' },
        capturedIo(),
        runtime,
      ),
    /stale or non-passing evidence/,
  );

  verifyTest(runtime, project, 'workspace-drift', 'work.txt');
  assert.equal(
    closeTask(
      { project, id: 'workspace-drift', summary: 'Current workspace verified' },
      capturedIo(),
      runtime,
    ).status,
    'complete',
  );
});

test('workspace evidence detects staged-content drift even when status and worktree text match', () => {
  const { project, runtime } = projectFixture();
  const path = join(project, 'work.txt');
  writeFileSync(path, 'baseline\n');
  commit(project, 'baseline');
  writeFileSync(path, 'index-one\n');
  execFileSync('git', ['-C', project, 'add', 'work.txt']);
  writeFileSync(path, 'shared-worktree\n');
  initTask(
    runtime,
    { project, id: 'index-drift', objective: 'Track index state', acceptance: ['Tests'] },
    capturedIo(),
  );
  verifyTest(runtime, project, 'index-drift', 'work.txt');

  writeFileSync(path, 'index-two\n');
  execFileSync('git', ['-C', project, 'add', 'work.txt']);
  writeFileSync(path, 'shared-worktree\n');
  assert.throws(
    () =>
      closeTask(
        { project, id: 'index-drift', summary: 'Stale index evidence' },
        capturedIo(),
        runtime,
      ),
    /stale or non-passing evidence/,
  );
});

test('non-Git tasks use null HEAD evidence without false drift failures', () => {
  const root = mkdtempSync(join(tmpdir(), 'harness-task-nongit-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const project = join(root, 'project');
  mkdirSync(project, { recursive: true });
  writeFileSync(join(project, 'verification.txt'), 'verification scope\n');
  const runtime = harnessRuntime(root);
  const task = initTask(
    runtime,
    { project, id: 'non-git', objective: 'Support folders', acceptance: ['Observed'] },
    capturedIo(),
  );
  assert.equal(task.baseline.head, null);
  const accepted = verifyTest(runtime, project, 'non-git');
  assert.equal(first(first(accepted.acceptance).evidence).head, null);
  assert.equal(
    closeTask({ project, id: 'non-git', summary: 'Observed' }, capturedIo(), runtime).status,
    'complete',
  );
});
