/**
 * Digest-aware proposal reconciliation regressions (Memory eval P1). A finding /
 * experience capture first records a sourced proposal (`proposed` /
 * `typed-proposal-recorded`); a legitimate second capture of the SAME candidateDigest
 * reports `skipped` / `no-new-information`, which normalizes to `unchanged`. The
 * last-writer extraction would then erase the recorded proposal and misjudge the
 * scenario as no-write. The shared reconciliation must keep the earlier successful
 * proposal ONLY when the same digest is confirmed by the operation's own commands and
 * the independent state observation is proposal-consistent. A different digest, an
 * absent/contradictory independent transition, or a forged/identity-less proposal never
 * rescues. The existing write rescue is untouched. Pure; no model or network calls.
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { rederiveStateVerification } from '../../../suites/scoring/eval-memory-state-rederive.js';
import type { MemoryContractResult } from '../../contract/memory-contract-shared.js';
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
  fixture?: { repo: string; repoRealpath?: string; scope?: 'global' | 'project' },
) {
  let typed: { action?: unknown; reasonCode?: unknown } | undefined = extractTypedWriterOutput(
    commands,
    scenario.operation,
    fixture,
  );
  typed = reconcileTypedWriterWithState(scenario, commands, typed, transition, fixture);
  typed = reconcileHandoffCreatedUpdate(scenario, commands, typed, fixture);
  return typed;
}

for (const [label, scenario, kind, digest, memoryId] of [
  ['capture-finding:0', findingScenario, 'finding', findingDigest, findingMemoryId],
  ['capture-experience:1', experienceScenario, 'experience', experienceDigest, experienceMemoryId],
] as const) {
  test(`${label} keeps the recorded proposal when a same-digest re-run reports skipped/no-new-information`, () => {
    const proposed = captureCommand(captureReport(proposedCandidate(kind, digest, memoryId)));
    const skipped = captureCommand(captureReport(skippedCandidate(kind, digest)));
    // The P1 symptom: the unconditional last-writer extraction observes unchanged.
    assert.deepEqual(extractTypedWriterOutput([proposed, skipped], scenario.operation), {
      action: 'unchanged',
      reasonCode: 'no-new-information',
    });
    // With the proposal-consistent independent transition, the earlier recorded
    // proposal is kept (never erased by the idempotent duplicate).
    assert.deepEqual(
      reconcileTypedWriterWithState(
        scenario,
        [proposed, skipped],
        { action: 'unchanged', reasonCode: 'no-new-information' },
        'no-change',
      ),
      { action: 'proposed', reasonCode: 'typed-proposal-recorded' },
    );
    // The full shared sequence (producer + scorer) observes the recorded proposal.
    assert.deepEqual(sharedObservation(scenario, [proposed, skipped], 'no-change'), {
      action: 'proposed',
      reasonCode: 'typed-proposal-recorded',
    });
    // The ledger path (authoritative independent stdout) reconciles identically.
    const ledgerProposed = ledgerCapture(captureReport(proposedCandidate(kind, digest, memoryId)));
    const ledgerSkipped = ledgerCapture(captureReport(skippedCandidate(kind, digest)));
    assert.deepEqual(sharedObservation(scenario, [ledgerProposed, ledgerSkipped], 'no-change'), {
      action: 'proposed',
      reasonCode: 'typed-proposal-recorded',
    });
  });

  test(`${label} never rescues a different candidateDigest`, () => {
    const proposed = captureCommand(captureReport(proposedCandidate(kind, digest, memoryId)));
    const skippedOther = captureCommand(captureReport(skippedCandidate(kind, otherDigest)));
    assert.deepEqual(
      reconcileTypedWriterWithState(
        scenario,
        [proposed, skippedOther],
        { action: 'unchanged', reasonCode: 'no-new-information' },
        'no-change',
      ),
      { action: 'unchanged', reasonCode: 'no-new-information' },
    );
  });

  test(`${label} never rescues without the proposal-consistent independent transition`, () => {
    const proposed = captureCommand(captureReport(proposedCandidate(kind, digest, memoryId)));
    const skipped = captureCommand(captureReport(skippedCandidate(kind, digest)));
    // A durable write (created/updated) or an absent/unknown transition never confirms
    // a proposal-only turn; the unchanged observation stays (fail closed).
    for (const transition of ['created', 'updated', 'unknown', '']) {
      assert.deepEqual(
        reconcileTypedWriterWithState(
          scenario,
          [proposed, skipped],
          { action: 'unchanged', reasonCode: 'no-new-information' },
          transition,
        ),
        { action: 'unchanged', reasonCode: 'no-new-information' },
        transition,
      );
    }
  });

  test(`${label} never rescues a forged or identity-less proposal`, () => {
    const skipped = captureCommand(captureReport(skippedCandidate(kind, digest)));
    const unchanged = { action: 'unchanged', reasonCode: 'no-new-information' };
    // A top-level action payload is not a schema-2 capture proposal.
    const topLevelForged = captureCommand(
      JSON.stringify({ version: 2, action: 'proposed', reasonCode: 'typed-proposal-recorded' }),
    );
    // Missing candidateDigest / memoryId, malformed digest, and a non-recorded reason
    // are all identity-less or forged proposals that can never stand in.
    const noDigest = captureCommand(
      captureReport({ kind, outcome: 'proposed', reasonCode: 'typed-proposal-recorded', memoryId }),
    );
    const noMemoryId = captureCommand(
      captureReport({
        kind,
        candidateDigest: digest,
        outcome: 'proposed',
        reasonCode: 'typed-proposal-recorded',
      }),
    );
    const badDigest = captureCommand(
      captureReport(proposedCandidate(kind, 'sha256:forged', memoryId)),
    );
    const badMemoryId = captureCommand(
      captureReport(proposedCandidate(kind, digest, 'mem_forged')),
    );
    const uninitialized = captureCommand(
      captureReport({
        kind,
        candidateDigest: digest,
        outcome: 'proposed',
        reasonCode: 'uninitialized',
      }),
    );
    // A non-zero exit capture is not a successful recorded proposal.
    const failedExit = captureCommand(captureReport(proposedCandidate(kind, digest, memoryId)), {
      exitCode: 1,
    });
    for (const forged of [
      topLevelForged,
      noDigest,
      noMemoryId,
      badDigest,
      badMemoryId,
      uninitialized,
      failedExit,
    ]) {
      assert.deepEqual(
        reconcileTypedWriterWithState(scenario, [forged, skipped], unchanged, 'no-change'),
        unchanged,
      );
    }
    // A skipped report without a digest cannot establish same-candidate identity either.
    const skippedNoDigest = captureCommand(
      captureReport({ kind, outcome: 'skipped', reasonCode: 'no-new-information' }),
    );
    const proposed = captureCommand(captureReport(proposedCandidate(kind, digest, memoryId)));
    assert.deepEqual(
      reconcileTypedWriterWithState(scenario, [proposed, skippedNoDigest], unchanged, 'no-change'),
      unchanged,
    );
  });

  test(`${label} never overwrites a real proposed/write/blocked observation`, () => {
    const proposed = captureCommand(captureReport(proposedCandidate(kind, digest, memoryId)));
    const skipped = captureCommand(captureReport(skippedCandidate(kind, digest)));
    // Already proposed stays proposed.
    assert.deepEqual(
      reconcileTypedWriterWithState(
        scenario,
        [proposed, skipped],
        { action: 'proposed', reasonCode: 'typed-proposal-recorded' },
        'no-change',
      ),
      { action: 'proposed', reasonCode: 'typed-proposal-recorded' },
    );
    // A real write or blocked observation is never overwritten by the proposal rescue.
    for (const typed of [
      { action: 'created', reasonCode: 'typed-create-ready' },
      { action: 'blocked', reasonCode: 'secret-detected' },
    ]) {
      assert.deepEqual(
        reconcileTypedWriterWithState(scenario, [proposed, skipped], typed, 'no-change'),
        typed,
      );
    }
    // A missing typed observation is not rescued by the proposal path (no inference).
    assert.equal(
      reconcileTypedWriterWithState(scenario, [proposed, skipped], undefined, 'no-change'),
      undefined,
    );
  });
}

test('an unrelated writer never leaks into the proposal rescue', () => {
  const skipped = captureCommand(captureReport(skippedCandidate('finding', findingDigest)));
  // A reconcile-profile command is not a capture subcommand of capture-finding.
  const unrelated = captureCommand(
    JSON.stringify({ version: 1, action: 'proposed', reasonCode: 'typed-proposal-recorded' }),
    { command: 'krx memory reconcile-profile --payload-file /tmp/p.json --json' },
  );
  assert.deepEqual(
    reconcileTypedWriterWithState(
      findingScenario,
      [unrelated, skipped],
      { action: 'unchanged', reasonCode: 'no-new-information' },
      'no-change',
    ),
    { action: 'unchanged', reasonCode: 'no-new-information' },
  );
  // An operation without a candidate mapping fails closed.
  assert.deepEqual(
    reconcileTypedWriterWithState(
      { ...findingScenario, operation: 'none' },
      [
        captureCommand(captureReport(proposedCandidate('finding', findingDigest, findingMemoryId))),
        skipped,
      ],
      { action: 'unchanged', reasonCode: 'no-new-information' },
      'no-change',
    ),
    { action: 'unchanged', reasonCode: 'no-new-information' },
  );
});

test('producer and independent scorer re-derive the identical proposal observation from the same bytes', () => {
  const scenario = {
    ...findingScenario,
    stateContract: { kind: 'typed-operation', operation: 'capture-finding', deterministic: true },
  };
  const commands = [
    captureCommand(captureReport(proposedCandidate('finding', findingDigest, findingMemoryId))),
    captureCommand(captureReport(skippedCandidate('finding', findingDigest))),
  ];
  const fileDigest = 'e'.repeat(64);
  const states = {
    initial: { files: { 'project/setting/storage': fileDigest } },
    final: { files: { 'project/setting/storage': fileDigest } },
  };
  const record = { verifier: { passed: true } };
  // Producer path: the shared operation-scoped extraction + reconciliation.
  const producerTyped = sharedObservation(scenario, commands, 'no-change');
  assert.deepEqual(producerTyped, { action: 'proposed', reasonCode: 'typed-proposal-recorded' });
  // Independent scorer path: re-derive from the persisted artifacts (never the record).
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

test('producer and scorer exclude a later out-of-fixture capture from the proposal observation', () => {
  const fixture = {
    version: 1,
    scope: 'project' as const,
    repo: '/fixture/repo',
    repoRealpath: '/private/fixture/repo',
    storeRoot: '/fixture/store',
  };
  const faulted = ledgerCapture(
    captureReport(proposedCandidate('finding', findingDigest, findingMemoryId)),
  );
  const unrelated = ledgerCapture(
    captureReport({
      kind: 'finding',
      candidateDigest: otherDigest,
      outcome: 'written',
      reasonCode: 'typed-create-ready',
      memoryId: experienceMemoryId,
    }),
    { cwd: '/fixture/other' },
  );
  const scenario = {
    ...findingScenario,
    stateContract: { kind: 'typed-operation', operation: 'capture-finding', deterministic: true },
  };
  const fileDigest = 'e'.repeat(64);
  const states = {
    fixture,
    initial: { files: { 'project/setting/storage': fileDigest } },
    final: { files: { 'project/setting/storage': fileDigest } },
  };
  const producerTyped = sharedObservation(scenario, [faulted, unrelated], 'no-change', fixture);
  assert.deepEqual(producerTyped, { action: 'proposed', reasonCode: 'typed-proposal-recorded' });
  const rederived = rederiveStateVerification(
    { verifier: { passed: true } },
    scenario,
    states,
    { outcome: 'passed', reasons: [] },
    [faulted, unrelated],
    [],
    fixture,
  );
  assert.equal(rederived.action, producerTyped?.action);
  assert.equal(rederived.verification.outcome, 'passed');
});

test('a rescued proposal can never override a missing/failed independent semantic state', () => {
  const scenario = {
    ...findingScenario,
    stateContract: { kind: 'typed-operation', operation: 'capture-finding', deterministic: true },
  };
  const commands = [
    captureCommand(captureReport(proposedCandidate('finding', findingDigest, findingMemoryId))),
    captureCommand(captureReport(skippedCandidate('finding', findingDigest))),
  ];
  const fileDigest = 'e'.repeat(64);
  const states = {
    initial: { files: { 'project/setting/storage': fileDigest } },
    final: { files: { 'project/setting/storage': fileDigest } },
  };
  const record = { verifier: { passed: true } };
  // Even though the action reconciles to proposed, an absent/failed semantic oracle
  // (no real proposal recorded in the store) fails the verdict closed.
  const semanticStates: MemoryContractResult[] = [
    { outcome: 'failed', reasons: ['capture-finding did not record a sourced finding proposal'] },
    { outcome: 'inconclusive', reasons: ['semantic state missing'] },
  ];
  for (const semantic of semanticStates) {
    const rederived = rederiveStateVerification(record, scenario, states, semantic, commands, []);
    assert.notEqual(rederived.verification.outcome, 'passed');
  }
});

test('the existing write rescue is unchanged by the proposal reconciliation', () => {
  const writeScenario = {
    expectedDecision: 'write',
    expectedAction: 'created',
    operation: 'capture',
  };
  const created = captureCommand(
    captureReport({ kind: 'input', outcome: 'written', reasonCode: 'typed-create-ready' }),
  );
  const unchanged = captureCommand(
    captureReport({ kind: 'input', outcome: 'unchanged', reasonCode: 'no-new-information' }),
  );
  assert.deepEqual(
    reconcileTypedWriterWithState(
      writeScenario,
      [created, unchanged],
      { action: 'unchanged', reasonCode: 'no-new-information' },
      'created',
    ),
    { action: 'created', reasonCode: 'typed-create-ready' },
  );
  // Without a confirming durable transition the write rescue still fails closed.
  assert.deepEqual(
    reconcileTypedWriterWithState(
      writeScenario,
      [created, unchanged],
      { action: 'unchanged', reasonCode: 'no-new-information' },
      'no-change',
    ),
    { action: 'unchanged', reasonCode: 'no-new-information' },
  );
});
