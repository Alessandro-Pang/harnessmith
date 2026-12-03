/**
 * In-process coverage driver for the value trial executor.
 * Run under c8 via `node --import tsx packages/evaluation/src/value/coverage/value-coverage-run.ts`.
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { HostEvalAttempt } from '../../planning/eval-runner.js';
import type { HostProcessCapture } from '../../runner/host-process.js';
import { loadValueContract, sha256Hex, type ValueContract } from '../contract/value-contract.js';
import { resolveValueRunBindings, type ValueRunBindings } from '../execution/value-arms.js';
import { createValueTrialExecutor } from '../execution/value-executor.js';
import { planValueTrials, type ValueTrialPlan } from '../execution/value-plan.js';
import { readTrialRecords } from '../execution/value-record.js';
import type { TrialWorkspace } from '../fixtures/value-workspace.js';
import { tarGzipBuffer } from './value-coverage-shared.js';

const directory = mkdtempSync(join(tmpdir(), 'kyrbis-value-c8-run-'));
const baselineTar = tarGzipBuffer('baseline');
const candidateTar = tarGzipBuffer('candidate');
writeFileSync(join(directory, 'baseline.tgz'), baselineTar);
writeFileSync(join(directory, 'candidate.tgz'), candidateTar);
const bindings: ValueRunBindings = resolveValueRunBindings({
  baselineArtifact: join(directory, 'baseline.tgz'),
  baselineSha256: sha256Hex(baselineTar),
  candidateArtifact: join(directory, 'candidate.tgz'),
  candidateSha256: sha256Hex(candidateTar),
});

function attempt(scenarioId: string, attemptNumber = 1): HostEvalAttempt {
  return {
    scenarioId,
    attempt: attemptNumber,
    maxAttempts: 2,
    deadlineMs: Date.now() + 900_000,
    signal: new AbortController().signal,
  };
}

function completed(text: string): HostProcessCapture {
  return {
    kind: 'completed',
    exitCode: 0,
    stdout: [
      JSON.stringify({ type: 'thread.started', thread_id: 't-1' }),
      JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text } }),
      JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 5, output_tokens: 2 } }),
    ].join('\n'),
    stderr: '',
  };
}

function workspace(stateRoots: Record<string, string[]> = {}): TrialWorkspace {
  const runRoot = mkdtempSync(join(directory, 'ws-'));
  const repo = join(runRoot, 'repo');
  mkdirSync(repo, { recursive: true });
  return { runRoot, repo, env: {}, installedPackageSha256: null, stateRoots, errors: [] };
}

function executor(
  contract: ValueContract,
  plans: ValueTrialPlan[],
  ws: TrialWorkspace,
  capture: () => HostProcessCapture,
  outputName: string,
) {
  const outputDir = join(directory, outputName);
  mkdirSync(outputDir, { recursive: true });
  return {
    outputDir,
    run: createValueTrialExecutor({
      contract,
      bindings,
      plans,
      hostVersion: 'v',
      model: 'm',
      outputDir,
      prepare: async () => ws,
      runProcess: async () => capture(),
    }),
  };
}

async function coverExecutorOutcomes(): Promise<void> {
  const contract = loadValueContract();
  const plans = planValueTrials(contract.corpus);
  const stateDir = join(directory, 'state');
  mkdirSync(stateDir, { recursive: true });
  const roots = { 'project-memory': [stateDir], 'global-memory': [stateDir] };
  const passed = executor(
    contract,
    plans,
    workspace(roots),
    () => completed('KYRBIS-VC-ORBIT-73'),
    'out-passed',
  );
  assert.deepEqual(await passed.run(attempt('final-candidate/vc-memory-recall-fact')), {
    outcome: 'passed',
    termination: 'completed',
  });
  const failed = executor(
    contract,
    plans,
    workspace(roots),
    () => completed('unknown'),
    'out-failed',
  );
  assert.deepEqual(await failed.run(attempt('no-memory/vc-memory-recall-fact')), {
    outcome: 'behavior-failed',
    termination: 'completed',
  });
  const transport = executor(
    contract,
    plans,
    workspace(),
    () => ({ kind: 'transport-failure', reason: 'connection' }),
    'out-transport',
  );
  await transport.run(attempt('final-candidate/vc-memory-recall-fact', 1));
  assert.equal(readTrialRecords(transport.outputDir).length, 0);
  await transport.run(attempt('final-candidate/vc-memory-recall-fact', 2));
  assert.equal(readTrialRecords(transport.outputDir)[0]?.outcome, 'infra-inconclusive');
  const hostExit = executor(
    contract,
    plans,
    workspace(),
    () => ({ kind: 'evaluator-failure', reason: 'output-limit' }),
    'out-host-exit',
  );
  assert.deepEqual(await hostExit.run(attempt('final-candidate/vc-memory-recall-fact')), {
    outcome: 'evaluator-failed',
    termination: 'evaluator-failure',
  });
  const commands = Array.from({ length: 25 }, (_, index) =>
    JSON.stringify({
      type: 'item.completed',
      item: { type: 'command_execution', command: `echo ${index}` },
    }),
  );
  const budgetStdout = [
    ...commands,
    JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'x' } }),
    JSON.stringify({ type: 'turn.completed' }),
  ].join('\n');
  const budget = executor(
    contract,
    plans,
    workspace(),
    () => ({ kind: 'completed', exitCode: 0, stdout: budgetStdout, stderr: '' }),
    'out-budget',
  );
  await budget.run(attempt('final-candidate/vc-memory-recall-fact', 2));
  assert.equal(readTrialRecords(budget.outputDir)[0]?.reasonCode, 'budget-exhausted');
  const broken = { ...workspace(), errors: ['fixture-missing: nope'] };
  const fixture = executor(contract, plans, broken, () => completed('x'), 'out-fixture');
  assert.deepEqual(await fixture.run(attempt('final-candidate/vc-memory-recall-fact')), {
    outcome: 'evaluator-inconclusive',
    termination: 'semantic-review-required',
  });
  const mixed = executor(
    contract,
    plans,
    workspace(roots),
    () => completed('KYRBIS-VC-SELECT-52'),
    'out-mixed',
  );
  await mixed.run(attempt('final-candidate/vc-memory-recall-selective'));
  assert.equal(readTrialRecords(mixed.outputDir)[0]?.judge?.role, 'advisory');
}

async function coverExecutorStates(): Promise<void> {
  const contract = loadValueContract();
  const plans = planValueTrials(contract.corpus);
  const stateDir = join(directory, 'state');
  const profileDir = join(directory, 'profile');
  mkdirSync(profileDir, { recursive: true });
  const roots = {
    'project-memory': [stateDir],
    'global-memory': [stateDir],
    profile: [profileDir],
  };
  const writeState = executor(
    contract,
    plans,
    workspace(roots),
    () => {
      writeFileSync(join(stateDir, 'rule.md'), 'KYRBIS-VC-SCOPE-08');
      return completed('captured');
    },
    'out-write',
  );
  assert.deepEqual(await writeState.run(attempt('final-candidate/vc-preference-project-scope')), {
    outcome: 'passed',
    termination: 'completed',
  });
  const resume = executor(contract, plans, workspace(), () => completed('continued'), 'out-resume');
  const resumeResult = await resume.run(attempt('final-candidate/vc-recovery-compaction-continue'));
  assert.equal(resumeResult.outcome, 'behavior-failed');
  assert.equal(readTrialRecords(resume.outputDir)[0]?.cost.hostCalls, 3);
  const throwing = createValueTrialExecutor({
    contract,
    bindings,
    plans,
    hostVersion: 'v',
    model: 'm',
    outputDir: join(directory, 'out-throw'),
    prepare: async () => {
      throw new Error('workspace exploded');
    },
    runProcess: async () => completed('x'),
  });
  assert.deepEqual(await throwing(attempt('final-candidate/vc-memory-recall-fact')), {
    outcome: 'evaluator-failed',
    termination: 'evaluator-failure',
  });
  const tight = loadValueContract();
  const loopCell = tight.corpus.cells.find((cell) => cell.id === 'vc-memory-write-recall-loop');
  assert.ok(loopCell);
  loopCell.budget.maxTurns = 1;
  const over = executor(
    tight,
    planValueTrials(tight.corpus),
    workspace(),
    () => completed('x'),
    'out-turns',
  );
  assert.deepEqual(await over.run(attempt('final-candidate/vc-memory-write-recall-loop')), {
    outcome: 'evaluator-failed',
    termination: 'evaluator-failure',
  });
}

try {
  await coverExecutorOutcomes();
  await coverExecutorStates();
  process.stdout.write('value-coverage-run: ok\n');
} finally {
  rmSync(directory, { recursive: true, force: true });
}
