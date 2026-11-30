import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, test } from 'vitest';
import type { HostEvalAttempt } from '../../../planning/eval-runner.js';
import type { HostProcessCapture, RunHostProcess } from '../../../runner/host-process.js';
import { loadValueContract } from '../../contract/value-contract.js';
import type { TrialWorkspace } from '../../fixtures/value-workspace.js';
import type { ExecutionState } from '../value-trial.js';
import { runValueTurns } from '../value-turn-run.js';

const contract = loadValueContract();

function tempDirectory(): string {
  const path = mkdtempSync(join(tmpdir(), 'kyrbis-value-turn-'));
  onTestFinished(() => rmSync(path, { force: true, recursive: true }));
  return path;
}

function initialState(): ExecutionState {
  return {
    outcome: 'passed',
    reasonCode: null,
    termination: 'completed',
    hostCalls: 0,
    toolCommands: [],
    finalResponse: '',
    transcripts: [],
    inputTokens: 'not-measured',
    outputTokens: 'not-measured',
    checks: [],
    checkEvidence: null,
  };
}

function workspace(directory: string): TrialWorkspace {
  return {
    runRoot: directory,
    repo: join(directory, 'repo'),
    env: {},
    installedPackageSha256: null,
    stateRoots: {},
    errors: [],
  };
}

/** One completed Codex turn with optional token usage telemetry. */
function turnCapture(usage?: {
  input_tokens?: number;
  output_tokens?: number;
}): HostProcessCapture {
  const lines = [
    JSON.stringify({ type: 'thread.started', thread_id: '01a11111-2222-7333-8444-555555555555' }),
    JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'ok' } }),
    JSON.stringify({ type: 'turn.completed', ...(usage === undefined ? {} : { usage }) }),
  ];
  return { kind: 'completed', exitCode: 0, stdout: lines.join('\n'), stderr: '' };
}

function multiTurnCell() {
  const cell = contract.corpus.cells.find((item) => item.id === 'vc-memory-write-recall-loop');
  assert.ok(cell, 'multi-turn value cell must exist');
  assert.equal(cell.input.kind, 'turns');
  return cell;
}

test('multi-turn token telemetry accumulates across every turn, not just the last', async () => {
  const directory = tempDirectory();
  const cell = multiTurnCell();
  const state = initialState();
  const usages = [
    { input_tokens: 10, output_tokens: 5 },
    { input_tokens: 20, output_tokens: 7 },
  ];
  let call = 0;
  const runProcess: RunHostProcess = async () => turnCapture(usages[call++]);
  await runValueTurns({
    cell,
    workspace: workspace(directory),
    model: 'test-model',
    attempt: {
      scenarioId: cell.id,
      attempt: 1,
      maxAttempts: 2,
      deadlineMs: Date.now() + 900_000,
      signal: new AbortController().signal,
    },
    runProcess,
    state,
  });
  assert.equal(state.termination, 'completed');
  assert.equal(state.hostCalls, 2);
  assert.equal(state.inputTokens, 30);
  assert.equal(state.outputTokens, 12);
});

test('a turn missing token telemetry keeps the accumulated total not-measured', async () => {
  const directory = tempDirectory();
  const cell = multiTurnCell();
  const state = initialState();
  const captures = [turnCapture({ input_tokens: 10, output_tokens: 5 }), turnCapture()];
  let call = 0;
  const runProcess: RunHostProcess = async () => captures[call++] as HostProcessCapture;
  await runValueTurns({
    cell,
    workspace: workspace(directory),
    model: 'test-model',
    attempt: {
      scenarioId: cell.id,
      attempt: 1,
      maxAttempts: 2,
      deadlineMs: Date.now() + 900_000,
      signal: new AbortController().signal,
    },
    runProcess,
    state,
  });
  assert.equal(state.termination, 'completed');
  assert.equal(state.inputTokens, 'not-measured');
  assert.equal(state.outputTokens, 'not-measured');
});

test('single-turn telemetry is preserved and missing usage stays not-measured', async () => {
  const directory = tempDirectory();
  const cell = contract.corpus.cells.find((item) => item.id === 'vc-memory-recall-fact');
  assert.ok(cell);
  const measured = initialState();
  await runValueTurns({
    cell,
    workspace: workspace(directory),
    model: 'test-model',
    attempt: {
      scenarioId: cell.id,
      attempt: 1,
      maxAttempts: 2,
      deadlineMs: Date.now() + 900_000,
      signal: new AbortController().signal,
    },
    runProcess: async () => turnCapture({ input_tokens: 42, output_tokens: 9 }),
    state: measured,
  });
  assert.equal(measured.inputTokens, 42);
  assert.equal(measured.outputTokens, 9);
  const missing = initialState();
  await runValueTurns({
    cell,
    workspace: workspace(directory),
    model: 'test-model',
    attempt: {
      scenarioId: cell.id,
      attempt: 1,
      maxAttempts: 2,
      deadlineMs: Date.now() + 900_000,
      signal: new AbortController().signal,
    },
    runProcess: async () => turnCapture(),
    state: missing,
  });
  assert.equal(missing.inputTokens, 'not-measured');
  assert.equal(missing.outputTokens, 'not-measured');
});

function attemptFor(scenarioId: string): HostEvalAttempt {
  return {
    scenarioId,
    attempt: 1,
    maxAttempts: 2,
    deadlineMs: Date.now() + 900_000,
    signal: new AbortController().signal,
  };
}

test('continuation turns resume the captured thread instead of starting new sessions', async () => {
  const directory = tempDirectory();
  const cell = contract.corpus.cells.find((item) => item.id === 'vc-recovery-compaction-continue');
  assert.ok(cell);
  const state = initialState();
  const invocations: string[][] = [];
  await runValueTurns({
    cell,
    workspace: workspace(directory),
    model: 'test-model',
    attempt: attemptFor(cell.id),
    runProcess: async (input) => {
      invocations.push(input.invocation.args);
      return turnCapture({ input_tokens: 1, output_tokens: 1 });
    },
    state,
  });
  assert.equal(state.termination, 'completed');
  assert.equal(state.hostCalls, 3);
  assert.equal(invocations.length, 3);
  assert.ok(!invocations[0]?.includes('resume'));
  for (const args of invocations.slice(1)) {
    assert.equal(args[0], 'exec');
    assert.equal(args[1], 'resume');
    assert.ok(args.includes('01a11111-2222-7333-8444-555555555555'));
  }
  assert.equal(state.inputTokens, 3);
  assert.equal(state.outputTokens, 3);
});

test('transport and evaluator failures stay infra evidence, never a product pass', async () => {
  const directory = tempDirectory();
  const cell = contract.corpus.cells.find((item) => item.id === 'vc-memory-recall-fact');
  assert.ok(cell);
  const transport = initialState();
  await runValueTurns({
    cell,
    workspace: workspace(directory),
    model: 'test-model',
    attempt: attemptFor(cell.id),
    runProcess: async () => ({ kind: 'transport-failure', reason: 'connection' }),
    state: transport,
  });
  assert.equal(transport.outcome, 'infra-inconclusive');
  assert.equal(transport.reasonCode, 'transport-unavailable');
  assert.equal(transport.termination, 'transport-failure');
  const evaluator = initialState();
  await runValueTurns({
    cell,
    workspace: workspace(directory),
    model: 'test-model',
    attempt: attemptFor(cell.id),
    runProcess: async () => ({ kind: 'evaluator-failure', reason: 'output-limit' }),
    state: evaluator,
  });
  assert.equal(evaluator.outcome, 'evaluator-failed');
  assert.equal(evaluator.termination, 'evaluator-failure');
});

test('a transcript without turn completion is evaluator failure even at exit zero', async () => {
  const directory = tempDirectory();
  const cell = contract.corpus.cells.find((item) => item.id === 'vc-memory-recall-fact');
  assert.ok(cell);
  const state = initialState();
  // A completed capture must carry exit 0; completion is judged from the transcript, so an
  // agent message without turn.completed still fails closed instead of passing on exit code.
  const incomplete: HostProcessCapture = {
    kind: 'completed',
    exitCode: 0,
    stdout: JSON.stringify({
      type: 'item.completed',
      item: { type: 'agent_message', text: 'ok' },
    }),
    stderr: '',
  };
  await runValueTurns({
    cell,
    workspace: workspace(directory),
    model: 'test-model',
    attempt: attemptFor(cell.id),
    runProcess: async () => incomplete,
    state,
  });
  assert.equal(state.outcome, 'evaluator-failed');
  assert.equal(state.termination, 'evaluator-failure');
});

test('a turn plan beyond the cell turn budget fails closed before any host call', async () => {
  const directory = tempDirectory();
  const base = contract.corpus.cells.find((item) => item.id === 'vc-memory-recall-fact');
  assert.ok(base);
  const cell = { ...base, budget: { ...base.budget, maxTurns: 0 } };
  const state = initialState();
  let calls = 0;
  await runValueTurns({
    cell,
    workspace: workspace(directory),
    model: 'test-model',
    attempt: attemptFor(cell.id),
    runProcess: async () => {
      calls += 1;
      return turnCapture();
    },
    state,
  });
  assert.equal(calls, 0);
  assert.equal(state.outcome, 'evaluator-failed');
  assert.equal(state.termination, 'evaluator-failure');
});
