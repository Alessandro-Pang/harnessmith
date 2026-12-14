import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { capturedIo, first } from '../../../__tests__/helpers/harness.js';
import {
  bindVerifier,
  exitZeroVerifier,
  taskProjectFixture,
} from '../../../__tests__/helpers/task-project.js';
import { resolveTaskRoot } from '../../../__tests__/helpers/task-store.js';
import { parseVerifier, verifiersEqual } from '../../../lib/task/task-verifier.js';
import { closeTask, initTask } from '../task.js';
import { updateAcceptance } from '../task-acceptance.js';
import { verifyAcceptance } from '../task-verification.js';

const scope = ['verification.txt'];

function bind(
  runtime: ReturnType<typeof taskProjectFixture>['runtime'],
  project: string,
  id: string,
) {
  return bindVerifier(runtime, project, id, exitZeroVerifier(scope));
}

test('init pre-binds a verifier from JSON acceptance and verify re-executes it', () => {
  const { project, runtime } = taskProjectFixture();
  const verifier = exitZeroVerifier(scope);
  const created = initTask(
    runtime,
    {
      project,
      id: 'init-bound',
      objective: 'Pre-bind at planning time',
      acceptance: [JSON.stringify({ description: 'Mechanical proof', verifier })],
    },
    capturedIo(),
  );
  expect(first(created.acceptance).verifier).toEqual(verifier);
  const verified = verifyAcceptance(
    { project, id: 'init-bound', criterion: 'criterion-1' },
    capturedIo(),
    runtime,
  );
  expect(first(verified.acceptance).status).toBe('passed');
  const proof = first(first(verified.acceptance).evidence);
  if (proof.type !== 'test') throw new Error('Expected test evidence');
  expect(proof.verifier).toEqual(verifier);
});

test('verify rejects a criterion with no pre-bound verifier (agent command is only a proposal)', () => {
  const { project, runtime } = taskProjectFixture();
  initTask(
    runtime,
    { project, id: 'unbound', objective: 'No verifier yet', acceptance: ['Free text only'] },
    capturedIo(),
  );
  // An agent-invented command cannot pass without an explicit planning binding.
  assert.throws(
    () =>
      verifyAcceptance(
        {
          project,
          id: 'unbound',
          criterion: 'criterion-1',
          type: 'test',
          command: process.execPath,
          args: ['-e', 'process.exit(0)'],
          scope,
        },
        capturedIo(),
        runtime,
      ),
    /no pre-bound verifier/,
  );
  const ledger = JSON.parse(
    readFileSync(
      join(resolveTaskRoot(runtime, project), 'working', 'unbound', 'task.json'),
      'utf8',
    ),
  );
  expect(ledger.acceptance[0].status).toBe('pending');
  expect(ledger.acceptance[0].evidence).toEqual([]);
});

test('verify rejects drift in command, args, scopes, type and file against the pre-bound verifier', () => {
  const { project, runtime } = taskProjectFixture();
  initTask(
    runtime,
    { project, id: 'drift', objective: 'Reject swapped verifier', acceptance: ['Proof'] },
    capturedIo(),
  );
  bind(runtime, project, 'drift');

  assert.throws(
    () =>
      verifyAcceptance(
        { project, id: 'drift', criterion: 'criterion-1', command: 'some-other-command' },
        capturedIo(),
        runtime,
      ),
    /drift.*command/,
  );
  assert.throws(
    () =>
      verifyAcceptance(
        { project, id: 'drift', criterion: 'criterion-1', args: ['-e', 'process.exit(1)'] },
        capturedIo(),
        runtime,
      ),
    /drift.*args/,
  );
  assert.throws(
    () =>
      verifyAcceptance(
        { project, id: 'drift', criterion: 'criterion-1', scope: ['other.txt'] },
        capturedIo(),
        runtime,
      ),
    /drift.*scopes/,
  );
  assert.throws(
    () =>
      verifyAcceptance(
        { project, id: 'drift', criterion: 'criterion-1', type: 'command' },
        capturedIo(),
        runtime,
      ),
    /drift.*type/,
  );
  assert.throws(
    () =>
      verifyAcceptance(
        { project, id: 'drift', criterion: 'criterion-1', file: 'verification.txt' },
        capturedIo(),
        runtime,
      ),
    /drift.*file/,
  );
  // None of the drift attempts executed or persisted evidence.
  const ledger = JSON.parse(
    readFileSync(join(resolveTaskRoot(runtime, project), 'working', 'drift', 'task.json'), 'utf8'),
  );
  expect(ledger.acceptance[0].evidence).toEqual([]);
  expect(ledger.acceptance[0].status).toBe('pending');
});

test('changing the verifier invalidates older evidence and blocks complete until re-verified', () => {
  const { project, runtime } = taskProjectFixture();
  initTask(
    runtime,
    { project, id: 'rebind', objective: 'Invalidate on rebind', acceptance: ['Proof'] },
    capturedIo(),
  );
  bind(runtime, project, 'rebind');
  verifyAcceptance({ project, id: 'rebind', criterion: 'criterion-1' }, capturedIo(), runtime);
  expect(
    first(
      (
        JSON.parse(
          readFileSync(
            join(resolveTaskRoot(runtime, project), 'working', 'rebind', 'task.json'),
            'utf8',
          ),
        ) as { acceptance: Array<{ status: string }> }
      ).acceptance,
    ).status,
  ).toBe('passed');

  // Re-bind a different verifier: old proof is cleared and status resets.
  updateAcceptance(
    {
      project,
      id: 'rebind',
      criterion: 'criterion-1',
      verifier: JSON.stringify(exitZeroVerifier(scope, 'command')),
    },
    capturedIo(),
    runtime,
  );
  const rebound = JSON.parse(
    readFileSync(join(resolveTaskRoot(runtime, project), 'working', 'rebind', 'task.json'), 'utf8'),
  );
  expect(rebound.acceptance[0].status).toBe('pending');
  expect(rebound.acceptance[0].evidence).toEqual([]);
  assert.throws(
    () => closeTask({ project, id: 'rebind', summary: 'Old proof' }, capturedIo(), runtime),
    /acceptance is not passed/,
  );
});

test('changing the criterion description invalidates older evidence', () => {
  const { project, runtime } = taskProjectFixture();
  initTask(
    runtime,
    {
      project,
      id: 'redescribe',
      objective: 'Invalidate on description change',
      acceptance: ['Proof'],
    },
    capturedIo(),
  );
  bind(runtime, project, 'redescribe');
  verifyAcceptance({ project, id: 'redescribe', criterion: 'criterion-1' }, capturedIo(), runtime);
  updateAcceptance(
    { project, id: 'redescribe', criterion: 'criterion-1', description: 'A different criterion' },
    capturedIo(),
    runtime,
  );
  const ledger = JSON.parse(
    readFileSync(
      join(resolveTaskRoot(runtime, project), 'working', 'redescribe', 'task.json'),
      'utf8',
    ),
  );
  expect(ledger.acceptance[0].description).toBe('A different criterion');
  expect(ledger.acceptance[0].status).toBe('pending');
  expect(ledger.acceptance[0].evidence).toEqual([]);
});

test('a hand-edited ledger whose evidence verifier no longer matches cannot complete', () => {
  const { project, runtime } = taskProjectFixture();
  initTask(
    runtime,
    { project, id: 'forged-verifier', objective: 'Reject mismatched proof', acceptance: ['Proof'] },
    capturedIo(),
  );
  bind(runtime, project, 'forged-verifier');
  const verified = verifyAcceptance(
    { project, id: 'forged-verifier', criterion: 'criterion-1' },
    capturedIo(),
    runtime,
  );
  const path = join(resolveTaskRoot(runtime, project), 'working', 'forged-verifier', 'task.json');
  const ledger = JSON.parse(readFileSync(path, 'utf8'));
  // Tamper: keep the passed evidence but swap the criterion's pre-bound verifier.
  ledger.acceptance[0].verifier = exitZeroVerifier(scope, 'command');
  writeFileSync(path, `${JSON.stringify(ledger, null, 2)}\n`);
  expect(first(verified.acceptance).status).toBe('passed');
  assert.throws(
    () => closeTask({ project, id: 'forged-verifier', summary: 'Forged' }, capturedIo(), runtime),
    /stale or non-passing evidence/,
  );
});

test('parseVerifier normalizes shapes and verifiersEqual compares identity exactly', () => {
  const command = parseVerifier({ kind: 'test', command: ' node ', args: [], scopes: ['a'] });
  expect(command).toEqual({ kind: 'test', command: 'node', args: [], scopes: ['a'] });
  expect(
    verifiersEqual(
      command,
      parseVerifier({ kind: 'test', command: 'node', args: [], scopes: ['a'] }),
    ),
  ).toBe(true);
  expect(
    verifiersEqual(
      command,
      parseVerifier({ kind: 'test', command: 'node', args: [], scopes: ['b'] }),
    ),
  ).toBe(false);
  expect(verifiersEqual(undefined, undefined)).toBe(false);
  assert.throws(
    () => parseVerifier({ kind: 'test', command: 'node', args: [], scopes: [] }),
    /non-empty array/,
  );
  assert.throws(() => parseVerifier({ kind: 'file' }), /non-empty string/);
  assert.throws(() => parseVerifier({ kind: 'bogus' }), /Unsupported verifier kind/);
});

test('binding a non-executing verifier requires explicit acknowledgment', () => {
  const { project, runtime } = taskProjectFixture();
  initTask(
    runtime,
    { project, id: 'ack-required', objective: 'Explicit acknowledgment', acceptance: ['Proof'] },
    capturedIo(),
  );

  for (const verifier of [
    { kind: 'file', file: 'result.txt' },
    { kind: 'diff', scopes: ['.'] },
  ] as const) {
    assert.throws(
      () =>
        updateAcceptance(
          {
            project,
            id: 'ack-required',
            criterion: 'criterion-1',
            verifier: JSON.stringify(verifier),
          },
          capturedIo(),
          runtime,
        ),
      /explicit acknowledgment/u,
    );
  }

  const bound = updateAcceptance(
    {
      project,
      id: 'ack-required',
      criterion: 'criterion-1',
      verifier: JSON.stringify({ kind: 'diff', scopes: ['.'] }),
      acknowledgeVerifier: true,
    },
    capturedIo(),
    runtime,
  );
  assert.deepEqual(first(bound.acceptance).verifier, { kind: 'diff', scopes: ['.'] });

  // A command/test verifier still binds without an acknowledgment.
  const command = updateAcceptance(
    {
      project,
      id: 'ack-required',
      criterion: 'criterion-1',
      verifier: JSON.stringify(exitZeroVerifier(['.'])),
    },
    capturedIo(),
    runtime,
  );
  assert.equal(first(command.acceptance).verifier?.kind, 'test');
});
