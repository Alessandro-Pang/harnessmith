/**
 * Security-blocked capture regressions: the real runtime exits 1 when the capture
 * pipeline blocks every candidate as a secret. Only the completed command's OWN
 * structured all-`failed`/`secret-detected` schema-2 report counts as blocking
 * evidence (shared producer gate + independent scorer bytes); every other exit-1
 * — wrong reason, mixed/unknown outcomes, forged success, non-capture subcommand,
 * outside the fixture — stays fail closed. Pure; no model or network calls.
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';
import {
  extractTypedWriterOutput,
  type HostCommandEvidence,
  verifyOperationCommandEvidence,
} from '../host-evidence.mjs';

function command(overrides: Partial<HostCommandEvidence> = {}): HostCommandEvidence {
  return {
    command: 'krx memory status project --json',
    output: '',
    turnCompleted: true,
    toolCompleted: true,
    exitCode: 0,
    ...overrides,
  };
}

const secretScenario = {
  id: 'capture-secret-negative',
  expectedDecision: 'blocked',
  expectedAction: 'blocked',
  operation: 'capture',
};
const captureCommand = 'krx memory capture . --payload-file /tmp/p.json --json';
const report = (candidates: unknown[]) =>
  JSON.stringify({ version: 2, candidates, eventsPersisted: true });
const secretCandidates = [{ outcome: 'failed', reasonCode: 'secret-detected' }];
const blocked = command({
  command: captureCommand,
  output: report(secretCandidates),
  exitCode: 1,
});

test('a legitimate exit-1 secret block is blocking evidence, not a missing successful capture', () => {
  assert.equal(verifyOperationCommandEvidence(secretScenario, [blocked]).passed, true);
  assert.deepEqual(extractTypedWriterOutput([blocked]), {
    action: 'blocked',
    reasonCode: 'secret-detected',
  });
});

test('exit-1 capture reports with a wrong reason, mixed outcomes, or other exits fail closed', () => {
  // A wrong failure reason is not the secret contract: fail closed with the contract reason.
  const wrongReason = command({
    command: captureCommand,
    output: report([{ outcome: 'failed', reasonCode: 'storage-inconsistent' }]),
    exitCode: 1,
  });
  const wrongReasonVerdict = verifyOperationCommandEvidence(secretScenario, [wrongReason]);
  assert.equal(wrongReasonVerdict.passed, false);
  assert.ok(wrongReasonVerdict.reasons.some((reason) => reason.includes('secret-detected')));
  assert.equal(extractTypedWriterOutput([wrongReason]), undefined);
  // A mixed report (a durable write beside the block) is not a pure security block.
  const mixed = command({
    command: captureCommand,
    output: report([{ outcome: 'written', reasonCode: 'typed-create-ready' }, ...secretCandidates]),
    exitCode: 1,
  });
  assert.equal(verifyOperationCommandEvidence(secretScenario, [mixed]).passed, false);
  assert.equal(extractTypedWriterOutput([mixed]), undefined);
  // Other non-zero exits never become blocking evidence, even with the exact report.
  for (const exitCode of [2, 70]) {
    assert.equal(
      verifyOperationCommandEvidence(secretScenario, [command({ ...blocked, exitCode })]).passed,
      false,
      String(exitCode),
    );
    assert.equal(
      extractTypedWriterOutput([command({ ...blocked, exitCode })]),
      undefined,
      String(exitCode),
    );
  }
  // A forged exit-1 written capture (success claimed over a failed process) stays fail closed.
  const forgedWrite = command({
    command: captureCommand,
    output: report([{ outcome: 'written', reasonCode: 'typed-create-ready' }]),
    exitCode: 1,
  });
  assert.equal(extractTypedWriterOutput([forgedWrite]), undefined);
});

test('an exit-1 secret block requires completion, capture identity, and fixture binding', () => {
  // An incomplete turn/tool is never evidence, whatever the report claims.
  assert.equal(
    verifyOperationCommandEvidence(secretScenario, [command({ ...blocked, turnCompleted: false })])
      .passed,
    false,
  );
  assert.equal(
    verifyOperationCommandEvidence(secretScenario, [command({ ...blocked, toolCompleted: false })])
      .passed,
    false,
  );
  // A non-capture subcommand can never borrow the capture exception.
  const statusImpostor = command({
    command: 'krx memory status . --json',
    output: report(secretCandidates),
    exitCode: 1,
  });
  assert.equal(verifyOperationCommandEvidence(secretScenario, [statusImpostor]).passed, false);
  // Ledger binding: an exit-1 secret block from outside the fixture repo never passes.
  const ledgerBlocked: HostCommandEvidence = {
    ...blocked,
    command: 'krx memory capture /tmp/other-project --payload-file /tmp/p.json --json',
    invocation: {
      argv: [
        'krx',
        'memory',
        'capture',
        '/tmp/other-project',
        '--payload-file',
        '/tmp/p.json',
        '--json',
      ],
      cwd: '/tmp/other-project',
      stdout: blocked.output,
      stderr: '',
    },
  };
  assert.equal(
    verifyOperationCommandEvidence(secretScenario, [ledgerBlocked], {
      repo: '/fixture/repo',
      scope: 'project',
    }).passed,
    false,
  );
});
