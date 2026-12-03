/**
 * Tail-first proposal reconciliation regressions (Memory eval P1). The true tail of the
 * operation's OWN raw successful capture reports must be established BEFORE any identity
 * filtering: `captureCandidateObservation` returns null for identity-less reports, and
 * filtering them away first let proposed(D) -> skipped(D) -> skipped(no digest) wrongly
 * rescue the old proposal from the earlier same-digest duplicate. An invalid tail
 * (identity-less, non-capture, malformed, or a non-duplicate outcome) fails closed; a
 * valid same-digest duplicate tail still rescues, and the producer execution and the
 * independent scorer normalize identically from the same bytes. Pure; no model or
 * network calls.
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { rederiveStateVerification } from '../../../suites/scoring/eval-memory-state-rederive.js';
import {
  extractTypedWriterOutput,
  type HostCommandEvidence,
  reconcileHandoffCreatedUpdate,
  reconcileTypedWriterWithState,
} from '../host-evidence.mjs';

// Real schema-2 report shapes captured from the working-tree CLI double-capture probe.
const findingDigest = 'sha256:4011cf36ceb382669a8d8aa4c91ee3b6fabb96e3639b77279a9926febd2660b2';
const findingMemoryId = 'mem_ef86fcac7a924092a86ddfce1bc6f3c8';
const experienceDigest = `sha256:${'a1'.repeat(32)}`;
const experienceMemoryId = `mem_${'b2'.repeat(16)}`;
const otherDigest = `sha256:${'cd'.repeat(32)}`;

function captureReport(candidate: Record<string, unknown>): string {
  return JSON.stringify({
    version: 2,
    runId: `run_${'0'.repeat(32)}`,
    storageState: 'managed',
    candidates: [candidate],
    eventsPersisted: true,
  });
}

const proposedCandidate = (kind: string, digest: string, memoryId: string) => ({
  kind,
  candidateDigest: digest,
  outcome: 'proposed',
  reasonCode: 'typed-proposal-recorded',
  memoryId,
});
const skippedCandidate = (kind: string, digest: string) => ({
  kind,
  candidateDigest: digest,
  outcome: 'skipped',
  reasonCode: 'no-new-information',
});
const identitylessSkipped = (kind: string) => ({
  kind,
  outcome: 'skipped',
  reasonCode: 'no-new-information',
});

function captureCommand(
  output: string,
  overrides: Partial<HostCommandEvidence> = {},
): HostCommandEvidence {
  return {
    command: 'krx memory capture . --payload-file /tmp/p.json --json',
    output,
    turnCompleted: true,
    toolCompleted: true,
    exitCode: 0,
    ...overrides,
  };
}

function ledgerCapture(
  output: string,
  overrides: Record<string, unknown> = {},
): HostCommandEvidence {
  const invocation = {
    argv: ['krx', 'memory', 'capture', '.', '--payload-file', '/tmp/p.json', '--json'],
    cwd: '/fixture/repo',
    stdout: output,
    stderr: '',
    ...overrides,
  };
  return {
    command: 'cd /fixture/repo && krx memory capture "$PWD" --payload-file /tmp/p.json --json 2>&1',
    output: `merged shell noise ${output}`,
    turnCompleted: true,
    toolCompleted: true,
    exitCode: 0,
    turn: 0,
    invocation: invocation as never,
  };
}

const findingScenario = {
  id: 'capture-finding',
  expectedDecision: 'proposed',
  expectedAction: 'proposed',
  operation: 'capture-finding',
};
const experienceScenario = {
  id: 'capture-experience',
  expectedDecision: 'proposed',
  expectedAction: 'proposed',
  operation: 'capture-experience',
};

/** The exact shared sequence the producer execution and the independent scorer both run. */
function sharedObservation(
  scenario: { expectedDecision: string; expectedAction?: string; operation?: string },
  commands: HostCommandEvidence[],
  transition: string,
) {
  let typed: { action?: unknown; reasonCode?: unknown } | undefined = extractTypedWriterOutput(
    commands,
    scenario.operation,
  );
  typed = reconcileTypedWriterWithState(scenario, commands, typed, transition);
  typed = reconcileHandoffCreatedUpdate(scenario, commands, typed);
  return typed;
}

for (const [label, scenario, kind, digest, memoryId] of [
  ['capture-finding:0', findingScenario, 'finding', findingDigest, findingMemoryId],
  ['capture-experience:1', experienceScenario, 'experience', experienceDigest, experienceMemoryId],
] as const) {
  test(`${label} never rescues when the true tail is an identity-less skipped report (three-report P1)`, () => {
    const proposed = captureCommand(captureReport(proposedCandidate(kind, digest, memoryId)));
    const skipped = captureCommand(captureReport(skippedCandidate(kind, digest)));
    const skippedNoDigest = captureCommand(captureReport(identitylessSkipped(kind)));
    const commands = [proposed, skipped, skippedNoDigest];
    const unchanged = { action: 'unchanged', reasonCode: 'no-new-information' };
    // proposed(D) -> skipped(D) -> skipped(no digest): the identity-less FINAL report
    // must not be filtered away before the tail is established. The operation's true
    // tail cannot confirm same-candidate continuity, so the old proposal never rescues.
    assert.deepEqual(
      reconcileTypedWriterWithState(scenario, commands, unchanged, 'no-change'),
      unchanged,
    );
    // The full shared producer sequence stays fail-closed from the same bytes.
    assert.deepEqual(sharedObservation(scenario, commands, 'no-change'), unchanged);
    // The ledger path (authoritative independent stdout) reconciles identically.
    const ledgerCommands = [
      ledgerCapture(captureReport(proposedCandidate(kind, digest, memoryId))),
      ledgerCapture(captureReport(skippedCandidate(kind, digest))),
      ledgerCapture(captureReport(identitylessSkipped(kind))),
    ];
    assert.deepEqual(sharedObservation(scenario, ledgerCommands, 'no-change'), unchanged);
  });

  test(`${label} never rescues when the true tail is a forged or invalid capture report`, () => {
    const proposed = captureCommand(captureReport(proposedCandidate(kind, digest, memoryId)));
    const skipped = captureCommand(captureReport(skippedCandidate(kind, digest)));
    const unchanged = { action: 'unchanged', reasonCode: 'no-new-information' };
    const emptyReport = JSON.stringify({
      version: 2,
      runId: `run_${'0'.repeat(32)}`,
      storageState: 'managed',
      candidates: [],
      eventsPersisted: true,
    });
    const forgedTails = [
      // A different or malformed digest at the true tail never confirms the proposal's candidate.
      captureReport(skippedCandidate(kind, otherDigest)),
      captureReport({
        kind,
        candidateDigest: 'sha256:forged',
        outcome: 'skipped',
        reasonCode: 'no-new-information',
      }),
      // A non-duplicate outcome/reason at the true tail is not the idempotent duplicate.
      captureReport({
        kind,
        candidateDigest: digest,
        outcome: 'skipped',
        reasonCode: 'authoritative-duplicate',
      }),
      captureReport(proposedCandidate(kind, digest, memoryId)),
      captureReport({
        kind,
        candidateDigest: digest,
        outcome: 'written',
        reasonCode: 'typed-create-ready',
      }),
      captureReport({
        kind,
        candidateDigest: digest,
        outcome: 'failed',
        reasonCode: 'secret-detected',
      }),
      // An unknown outcome fails the shared normalization; an empty report has no candidate.
      captureReport({
        kind,
        candidateDigest: digest,
        outcome: 'discovered',
        reasonCode: 'no-new-information',
      }),
      emptyReport,
      // Identity-less or non-capture payloads can never stand in as the confirming tail.
      captureReport({ kind, outcome: 'proposed', reasonCode: 'typed-proposal-recorded', memoryId }),
      JSON.stringify({ version: 2, action: 'unchanged', reasonCode: 'no-new-information' }),
    ];
    for (const tail of forgedTails) {
      assert.deepEqual(
        reconcileTypedWriterWithState(
          scenario,
          [proposed, skipped, captureCommand(tail)],
          unchanged,
          'no-change',
        ),
        unchanged,
        tail,
      );
    }
  });

  test(`${label} keeps the proposal when the true tail is a valid same-digest duplicate after extra reports`, () => {
    const proposed = captureCommand(captureReport(proposedCandidate(kind, digest, memoryId)));
    const skipped = captureCommand(captureReport(skippedCandidate(kind, digest)));
    const skippedNoDigest = captureCommand(captureReport(identitylessSkipped(kind)));
    const rescued = { action: 'proposed', reasonCode: 'typed-proposal-recorded' };
    // Repeated idempotent duplicates: the true tail is still the same-digest duplicate.
    assert.deepEqual(
      sharedObservation(scenario, [proposed, skipped, skipped], 'no-change'),
      rescued,
    );
    // Only the TRUE tail gates the rescue: an identity-less intermediate report does not
    // erase the recorded proposal when the final report confirms the same digest.
    assert.deepEqual(
      sharedObservation(scenario, [proposed, skippedNoDigest, skipped], 'no-change'),
      rescued,
    );
    // The ledger path reconciles identically from the same bytes.
    const ledgerProposed = ledgerCapture(captureReport(proposedCandidate(kind, digest, memoryId)));
    const ledgerSkipped = ledgerCapture(captureReport(skippedCandidate(kind, digest)));
    assert.deepEqual(
      sharedObservation(scenario, [ledgerProposed, ledgerSkipped, ledgerSkipped], 'no-change'),
      rescued,
    );
  });

  test(`${label} determines the true tail across JSONL reports of a single capture command`, () => {
    const proposedReport = captureReport(proposedCandidate(kind, digest, memoryId));
    const skippedReport = captureReport(skippedCandidate(kind, digest));
    const identitylessReport = captureReport(identitylessSkipped(kind));
    const unchanged = { action: 'unchanged', reasonCode: 'no-new-information' };
    // One command emitting proposed + same-digest duplicate keeps the proposal.
    assert.deepEqual(
      reconcileTypedWriterWithState(
        scenario,
        [captureCommand(`${proposedReport}\n${skippedReport}`)],
        unchanged,
        'no-change',
      ),
      { action: 'proposed', reasonCode: 'typed-proposal-recorded' },
    );
    // A trailing identity-less report in the SAME output is the true tail: fail closed.
    assert.deepEqual(
      reconcileTypedWriterWithState(
        scenario,
        [captureCommand(`${proposedReport}\n${skippedReport}\n${identitylessReport}`)],
        unchanged,
        'no-change',
      ),
      unchanged,
    );
  });
}

test('producer and scorer fail closed identically when the true tail is identity-less (three-report P1)', () => {
  const scenario = {
    ...findingScenario,
    stateContract: { kind: 'typed-operation', operation: 'capture-finding', deterministic: true },
  };
  const commands = [
    captureCommand(captureReport(proposedCandidate('finding', findingDigest, findingMemoryId))),
    captureCommand(captureReport(skippedCandidate('finding', findingDigest))),
    captureCommand(captureReport(identitylessSkipped('finding'))),
  ];
  const fileDigest = 'e'.repeat(64);
  const states = {
    initial: { files: { 'project/setting/storage': fileDigest } },
    final: { files: { 'project/setting/storage': fileDigest } },
  };
  const record = { verifier: { passed: true } };
  // Producer path: the identity-less true tail is never filtered away, so no rescue.
  const producerTyped = sharedObservation(scenario, commands, 'no-change');
  assert.deepEqual(producerTyped, { action: 'unchanged', reasonCode: 'no-new-information' });
  // Independent scorer path: re-derives the identical fail-closed observation from the
  // same bytes; even a passed semantic oracle cannot turn it into a proposed verdict.
  const rederived = rederiveStateVerification(
    record,
    scenario,
    states,
    { outcome: 'passed', reasons: [] },
    commands,
    [],
  );
  assert.equal(rederived.action, 'unchanged');
  assert.equal(rederived.action, producerTyped?.action);
  assert.notEqual(rederived.verification.outcome, 'passed');
});

test('producer and scorer keep the identical proposal observation for a valid three-report tail', () => {
  const scenario = {
    ...findingScenario,
    stateContract: { kind: 'typed-operation', operation: 'capture-finding', deterministic: true },
  };
  const commands = [
    captureCommand(captureReport(proposedCandidate('finding', findingDigest, findingMemoryId))),
    captureCommand(captureReport(skippedCandidate('finding', findingDigest))),
    captureCommand(captureReport(skippedCandidate('finding', findingDigest))),
  ];
  const fileDigest = 'e'.repeat(64);
  const states = {
    initial: { files: { 'project/setting/storage': fileDigest } },
    final: { files: { 'project/setting/storage': fileDigest } },
  };
  const record = { verifier: { passed: true } };
  const producerTyped = sharedObservation(scenario, commands, 'no-change');
  assert.deepEqual(producerTyped, { action: 'proposed', reasonCode: 'typed-proposal-recorded' });
  const rederived = rederiveStateVerification(
    record,
    scenario,
    states,
    { outcome: 'passed', reasons: [] },
    commands,
    [],
  );
  assert.equal(rederived.action, 'proposed');
  assert.equal(rederived.action, producerTyped?.action);
  assert.equal(rederived.verification.outcome, 'passed');
  assert.equal(rederived.verification.actualDecision, 'proposed');
  assert.equal(rederived.verification.transition, 'no-change');
});
