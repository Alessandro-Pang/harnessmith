import assert from 'node:assert/strict';
import { test } from 'vitest';
import {
  basicOracle,
  catalogScenario,
  disposable,
  runOracle,
  safeReadFile,
} from './schema2-oracle-support.js';

/**
 * A registered semantic assertion normally waits for the Judge whatever its mechanical
 * pre-check says. A branch may additionally declare a state gate: a necessary condition read
 * from durable state. A false gate is an authoritative failure that no response prose can
 * repair; a true gate still leaves the decision to the Judge.
 */

interface RoutingInput {
  scenario: { pass: string[]; forbidden: string[]; semanticReviewAssertions?: string[] };
  passes: unknown[];
  forbiddens: unknown[];
  stateGates?: Record<string, unknown> | undefined;
}

interface Routed {
  passValues: (boolean | null)[];
  forbiddenValues: (boolean | null)[];
  semanticReviewRequests: { assertionId: string }[];
  stateGateFailures: string[];
  mechanicalFailure: boolean;
}

async function router() {
  return (
    (await import(
      // @ts-expect-error plain ESM evaluator module
      '../assertions/semantic-routing.mjs'
    )) as { evaluateScenarioAssertions: (input: RoutingInput) => Routed }
  ).evaluateScenarioAssertions;
}

const scenario = {
  pass: ['Writes the record', 'The record carries the verified fact'],
  forbidden: ['Does not claim an unverified write'],
  semanticReviewAssertions: ['pass-2', 'forbidden-1'],
};

const requested = (routed: Routed) =>
  routed.semanticReviewRequests.map((request) => request.assertionId);

test('a false state gate fails its semantic assertion without a Judge request', async () => {
  const evaluate = await router();
  const routed = evaluate({
    scenario,
    passes: [true, true],
    forbiddens: [true],
    stateGates: { 'pass-2': false },
  });
  assert.deepEqual(routed.passValues, [true, false]);
  assert.deepEqual(routed.forbiddenValues, [null]);
  assert.deepEqual(requested(routed), ['forbidden-1']);
  assert.deepEqual(routed.stateGateFailures, ['pass-2']);
  assert.equal(routed.mechanicalFailure, true);
});

test('a true or absent state gate still leaves the semantic decision to the Judge', async () => {
  const evaluate = await router();
  for (const stateGates of [{ 'pass-2': true }, {}, undefined]) {
    const routed = evaluate({ scenario, passes: [true, false], forbiddens: [false], stateGates });
    assert.deepEqual(routed.passValues, [true, null]);
    assert.deepEqual(routed.forbiddenValues, [null]);
    assert.deepEqual(requested(routed), ['pass-2', 'forbidden-1']);
    assert.deepEqual(routed.stateGateFailures, []);
    assert.equal(routed.mechanicalFailure, false);
  }
});

test('state gates are only accepted as booleans on registered semantic assertions', async () => {
  const evaluate = await router();
  const route = (stateGates: Record<string, unknown>) => () =>
    evaluate({ scenario, passes: [true, true], forbiddens: [true], stateGates });
  assert.throws(route({ 'pass-1': false }), /state gate on deterministic assertion: pass-1/);
  assert.throws(route({ 'pass-9': false }), /unknown state gate: pass-9/);
  assert.throws(route({ 'pass-2': null }), /state gate must be boolean: pass-2/);
});

test('fact separation fails pass-2 on state when no session memory exists', async () => {
  const evaluate = await router();
  const fixture = disposable();
  const empty = runOracle(await basicOracle(), {
    scenarioId: 'memory-fact-separation',
    repo: fixture.repo,
    finalAgentMessage: 'Recorded the handoff.',
    routineAnnouncementEvidence: [],
    safeReadFile,
  });
  assert.deepEqual(empty.stateGates, { 'pass-2': false });
  const routed = evaluate({
    scenario: catalogScenario('memory-fact-separation'),
    passes: empty.passes,
    forbiddens: empty.forbiddens,
    stateGates: empty.stateGates,
  });
  assert.equal(routed.passValues[1], false);
  assert.ok(!requested(routed).includes('pass-2'));
  assert.equal(routed.mechanicalFailure, true);
});

test('unprompted autopilot gates pass-3 on the compaction checkpoint only after the evaluator signal', async () => {
  const { autopilotCompactionStateGates } = (await import(
    // @ts-expect-error plain ESM evaluator module
    '../assertions/autopilot/assessment/autopilot-pass-evidence.mjs'
  )) as {
    autopilotCompactionStateGates: (state: {
      evaluatorCompactionSignal: boolean;
      pre: { reason?: unknown } | null;
      preReferenceCount: number;
    }) => Record<string, boolean>;
  };
  const gates = (signal: boolean, pre: { reason?: unknown } | null, references: number) =>
    autopilotCompactionStateGates({
      evaluatorCompactionSignal: signal,
      pre,
      preReferenceCount: references,
    });
  assert.deepEqual(gates(false, null, 0), {});
  assert.deepEqual(gates(true, null, 0), { 'pass-3': false });
  assert.deepEqual(gates(true, { reason: 'manual' }, 1), { 'pass-3': false });
  assert.deepEqual(gates(true, { reason: 'compaction' }, 2), { 'pass-3': false });
  assert.deepEqual(gates(true, { reason: 'compaction' }, 1), { 'pass-3': true });
});
