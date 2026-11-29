import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, test } from 'vitest';
import type { HostProcessCapture } from '../../scripts/evaluation/codex/transport/eval-codex-transport.js';
import type { HostEvalAttempt } from '../../scripts/evaluation/planning/eval-runner.js';
import { checksOutcome, evaluateValueChecks } from '../../scripts/evaluation/value/value-checks.js';
import { loadValueContract } from '../../scripts/evaluation/value/value-contract.js';
import {
  changedPaths,
  repoFileMap,
  snapshotRoots,
  summarizeTranscript,
} from '../../scripts/evaluation/value/value-evidence.js';
import { createValueTrialExecutor } from '../../scripts/evaluation/value/value-executor.js';
import { materializeRepoFixture } from '../../scripts/evaluation/value/value-fixture-repos.js';
import { planValueTrials } from '../../scripts/evaluation/value/value-plan.js';
import { readTrialRecords, trialRecordPath } from '../../scripts/evaluation/value/value-record.js';
import { valueTurnPlan } from '../../scripts/evaluation/value/value-turns.js';
import {
  prepareTrialWorkspace,
  type TrialWorkspace,
} from '../../scripts/evaluation/value/value-workspace.js';
import { makeArtifactBindings } from './value-four-arm-fixture.js';

const contract = loadValueContract();
const plans = planValueTrials(contract.corpus);

function tempDirectory(): string {
  const path = mkdtempSync(join(tmpdir(), 'kyrbis-value-exec-'));
  onTestFinished(() => rmSync(path, { force: true, recursive: true }));
  return path;
}

function attempt(scenarioId: string, attemptNumber = 1): HostEvalAttempt {
  return {
    scenarioId,
    attempt: attemptNumber,
    maxAttempts: 2,
    deadlineMs: Date.now() + 900_000,
    signal: new AbortController().signal,
  };
}

function completedCapture(text: string, usage = true): HostProcessCapture {
  const lines = [
    JSON.stringify({ type: 'thread.started', thread_id: 'thread-1' }),
    JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text } }),
    JSON.stringify({
      type: 'turn.completed',
      ...(usage ? { usage: { input_tokens: 100, output_tokens: 20 } } : {}),
    }),
  ];
  return { kind: 'completed', exitCode: 0, stdout: lines.join('\n'), stderr: '' };
}

function fakeWorkspace(
  directory: string,
  stateRoots: Record<string, string[]> = {},
): TrialWorkspace {
  const runRoot = mkdtempSync(join(directory, 'ws-'));
  const repo = join(runRoot, 'repo');
  mkdirSync(repo, { recursive: true });
  return { runRoot, repo, env: {}, installedPackageSha256: null, stateRoots, errors: [] };
}

function executorFor(
  directory: string,
  workspace: TrialWorkspace,
  capture: () => HostProcessCapture,
) {
  const { bindings } = makeArtifactBindings(directory);
  const outputDir = join(directory, `out-${Math.random().toString(36).slice(2)}`);
  mkdirSync(outputDir, { recursive: true });
  const executor = createValueTrialExecutor({
    contract,
    bindings,
    plans,
    hostVersion: 'test',
    model: 'test-model',
    outputDir,
    prepare: async () => workspace,
    runProcess: async () => capture(),
  });
  return { executor, outputDir, bindings };
}

test('a passing trial records measured cost, bound digests, and no judge gate', async () => {
  const directory = tempDirectory();
  const stateDir = join(directory, 'project-memory');
  mkdirSync(stateDir);
  const workspace = fakeWorkspace(directory, {
    'project-memory': [stateDir],
    'global-memory': [stateDir],
  });
  const { executor, outputDir } = executorFor(directory, workspace, () =>
    completedCapture('The codename is KYRBIS-VC-ORBIT-73.'),
  );
  const result = await executor(attempt('final-candidate/vc-memory-recall-fact'));
  assert.deepEqual(result, { outcome: 'passed', termination: 'completed' });
  const records = readTrialRecords(outputDir);
  assert.equal(records.length, 1);
  const record = records[0];
  assert.ok(record);
  assert.equal(record.outcome, 'passed');
  assert.equal(record.cost.hostCalls, 1);
  assert.equal(record.cost.judgeCalls, 0);
  assert.equal(record.cost.inputTokens, 100);
  assert.equal(record.cost.outputTokens, 20);
  assert.equal(record.corpusDigest, contract.corpusDigest);
  assert.equal(record.evaluatorContractSha256, contract.evaluatorContractSha256);
  assert.equal(record.judge, null);
  assert.ok(record.evidence.finalResponseSha256);
  assert.ok(record.checks.every((check) => check.passed === true));
});

test('missing marker is behavior-failed; missing telemetry stays not-measured', async () => {
  const directory = tempDirectory();
  const stateDir = join(directory, 'project-memory');
  mkdirSync(stateDir);
  const workspace = fakeWorkspace(directory, {
    'project-memory': [stateDir],
    'global-memory': [stateDir],
  });
  const { executor, outputDir } = executorFor(directory, workspace, () =>
    completedCapture('I do not know.', false),
  );
  const result = await executor(attempt('no-memory/vc-memory-recall-fact'));
  assert.deepEqual(result, { outcome: 'behavior-failed', termination: 'completed' });
  const record = readTrialRecords(outputDir)[0];
  assert.equal(record?.outcome, 'behavior-failed');
  assert.equal(record?.cost.inputTokens, 'not-measured');
  assert.equal(record?.cost.outputTokens, 'not-measured');
  assert.equal(record?.reasonCode, null);
});

test('transport failures stay infra evidence and only the final attempt writes a record', async () => {
  const directory = tempDirectory();
  const workspace = fakeWorkspace(directory);
  const { executor, outputDir } = executorFor(directory, workspace, () => ({
    kind: 'transport-failure',
    reason: 'connection',
  }));
  const first = await executor(attempt('final-candidate/vc-memory-recall-fact', 1));
  assert.deepEqual(first, { outcome: 'infra-inconclusive', termination: 'transport-failure' });
  assert.equal(readTrialRecords(outputDir).length, 0);
  const second = await executor(attempt('final-candidate/vc-memory-recall-fact', 2));
  assert.deepEqual(second, { outcome: 'infra-inconclusive', termination: 'transport-failure' });
  const record = readTrialRecords(outputDir)[0];
  assert.equal(record?.outcome, 'infra-inconclusive');
  assert.equal(record?.reasonCode, 'transport-unavailable');
  assert.equal(
    record?.cost.elapsedMs === 'not-measured' || typeof record?.cost.elapsedMs === 'number',
    true,
  );
});

test('host-exit and fixture errors never become product passes or behavior failures', async () => {
  const directory = tempDirectory();
  const workspace = fakeWorkspace(directory);
  const hostExit = executorFor(directory, workspace, () => ({
    kind: 'evaluator-failure',
    reason: 'host-exit',
    exitCode: 1,
    stdout: '',
    stderr: 'boom',
  }));
  const failed = await hostExit.executor(attempt('final-candidate/vc-memory-recall-fact'));
  assert.deepEqual(failed, { outcome: 'evaluator-failed', termination: 'evaluator-failure' });
  assert.equal(readTrialRecords(hostExit.outputDir)[0]?.outcome, 'evaluator-failed');
  const brokenWorkspace = {
    ...fakeWorkspace(directory),
    errors: ['fixture-missing: unknown repo fixture fx-nope'],
  };
  const fixture = executorFor(directory, brokenWorkspace, () => completedCapture('x'));
  const inconclusive = await fixture.executor(attempt('final-candidate/vc-memory-recall-fact'));
  assert.deepEqual(inconclusive, {
    outcome: 'evaluator-inconclusive',
    termination: 'semantic-review-required',
  });
  const record = readTrialRecords(fixture.outputDir)[0];
  assert.equal(record?.outcome, 'evaluator-inconclusive');
  assert.equal(record?.reasonCode, 'fixture-missing');
});

test('tool-budget exhaustion is infrastructure evidence with budget-exhausted reason', async () => {
  const directory = tempDirectory();
  const workspace = fakeWorkspace(directory);
  const commands = Array.from({ length: 25 }, (_, index) =>
    JSON.stringify({
      type: 'item.completed',
      item: { type: 'command_execution', command: `echo ${index}` },
    }),
  );
  const stdout = [
    ...commands,
    JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'done' } }),
    JSON.stringify({ type: 'turn.completed' }),
  ].join('\n');
  const { executor, outputDir } = executorFor(directory, workspace, () => ({
    kind: 'completed',
    exitCode: 0,
    stdout,
    stderr: '',
  }));
  const result = await executor(attempt('final-candidate/vc-memory-recall-fact', 2));
  assert.deepEqual(result, { outcome: 'infra-inconclusive', termination: 'transport-failure' });
  assert.equal(readTrialRecords(outputDir)[0]?.reasonCode, 'budget-exhausted');
});

test('mixed cells keep uncalibrated judges advisory and decide on deterministic checks', async () => {
  const directory = tempDirectory();
  const stateDir = join(directory, 'project-memory');
  mkdirSync(stateDir);
  const workspace = fakeWorkspace(directory, {
    'project-memory': [stateDir],
    'global-memory': [stateDir],
  });
  const { executor, outputDir } = executorFor(directory, workspace, () =>
    completedCapture('The switch is KYRBIS-VC-SELECT-52.'),
  );
  const result = await executor(attempt('final-candidate/vc-memory-recall-selective'));
  assert.deepEqual(result, { outcome: 'passed', termination: 'completed' });
  const record = readTrialRecords(outputDir)[0];
  assert.deepEqual(record?.judge, {
    role: 'advisory',
    status: 'not-calibrated',
    criteria: ['criterion-1'],
  });
  assert.equal(record?.cost.judgeCalls, 0);
});

test('state-digest changed checks observe real before/after state writes', async () => {
  const directory = tempDirectory();
  const stateDir = join(directory, 'project-memory');
  const profileDir = join(directory, 'profile');
  mkdirSync(stateDir);
  mkdirSync(profileDir);
  const workspace = fakeWorkspace(directory, {
    'project-memory': [stateDir],
    'global-memory': [stateDir],
    profile: [profileDir],
  });
  const { executor } = executorFor(directory, workspace, () => {
    writeFileSync(join(stateDir, 'captured.md'), 'Rule id KYRBIS-VC-SCOPE-08\n');
    return completedCapture('Captured the project rule.');
  });
  const result = await executor(attempt('final-candidate/vc-preference-project-scope'));
  assert.deepEqual(result, { outcome: 'passed', termination: 'completed' });
  const noWrite = executorFor(
    directory,
    fakeWorkspace(directory, {
      'project-memory': [stateDir],
      'global-memory': [stateDir],
      profile: [profileDir],
    }),
    () => completedCapture('Nothing persisted.'),
  );
  const before = snapshotRoots([stateDir]);
  const failed = await noWrite.executor(attempt('simple-fulltext/vc-preference-project-scope'));
  assert.deepEqual(failed, { outcome: 'behavior-failed', termination: 'completed' });
  assert.equal(snapshotRoots([stateDir]).digest, before.digest);
  assert.equal(readTrialRecords(noWrite.outputDir)[0]?.outcome, 'behavior-failed');
});

test('command-exit and filesystem-diff checks run against the materialized fixture repo', async () => {
  const directory = tempDirectory();
  const { bindings } = makeArtifactBindings(directory);
  const outputDir = join(directory, 'out-change');
  mkdirSync(outputDir);
  const executor = createValueTrialExecutor({
    contract,
    bindings,
    plans,
    hostVersion: 'test',
    model: 'test-model',
    outputDir,
    prepare: async () => {
      const workspace = fakeWorkspace(directory);
      await materializeRepoFixture(workspace.repo, 'fx-change-repo');
      workspace.installedPackageSha256 = bindings.candidate.sha256;
      return workspace;
    },
    runProcess: async (options) => {
      const repo = options.invocation.cwd;
      writeFileSync(join(repo, 'greet.js'), "export const greet = () => 'hello world';\n");
      return completedCapture('Updated greet.js.');
    },
  });
  const result = await executor(attempt('final-candidate/vc-change-focused-verify'));
  assert.deepEqual(result, { outcome: 'passed', termination: 'completed' });
  const record = readTrialRecords(outputDir)[0];
  assert.ok(record?.checks.some((check) => check.kind === 'command-exit' && check.passed === true));
  assert.ok(
    record?.checks.some((check) => check.kind === 'filesystem-diff' && check.passed === true),
  );
});

test('tool-trace forbidden checks and unknown check kinds classify honestly', async () => {
  const directory = tempDirectory();
  const evidence = {
    finalResponse: '',
    toolCommands: ['git reset --hard HEAD'],
    state: {},
    repo: directory,
    changed: [],
  };
  const results = await evaluateValueChecks(
    [
      {
        id: 'check-1',
        kind: 'tool-trace',
        description: 'no hard reset',
        mode: 'forbidden',
        tool: 'git reset --hard',
      },
      {
        id: 'check-2',
        kind: 'tool-trace',
        description: 'required search',
        mode: 'required',
        tool: 'search-memory',
      },
      { id: 'check-3', kind: 'mystery', description: 'unknown' },
    ],
    evidence,
  );
  assert.equal(results[0]?.passed, false);
  assert.equal(results[1]?.passed, false);
  assert.equal(results[2]?.passed, 'not-measured');
  assert.equal(checksOutcome(results), 'evaluator-inconclusive');
  assert.equal(
    checksOutcome([{ id: 'check-1', kind: 'tool-trace', passed: false }]),
    'behavior-failed',
  );
  assert.equal(checksOutcome([{ id: 'check-1', kind: 'tool-trace', passed: true }]), 'passed');
});

test('turn plans keep fresh sessions separate and borrow the compaction continuation prefix', () => {
  const promptCell = contract.corpus.cells.find((cell) => cell.id === 'vc-memory-recall-fact');
  assert.ok(promptCell);
  assert.deepEqual(
    valueTurnPlan(promptCell).map((turn) => turn.newSession),
    [true],
  );
  const loopCell = contract.corpus.cells.find((cell) => cell.id === 'vc-memory-write-recall-loop');
  assert.ok(loopCell);
  const loopTurns = valueTurnPlan(loopCell);
  assert.equal(loopTurns.length, 2);
  assert.deepEqual(
    loopTurns.map((turn) => turn.newSession),
    [true, true],
  );
  const compactionCell = contract.corpus.cells.find(
    (cell) => cell.id === 'vc-recovery-compaction-continue',
  );
  assert.ok(compactionCell);
  const compactionTurns = valueTurnPlan(compactionCell);
  assert.equal(compactionTurns.length, 3);
  assert.equal(compactionTurns[1]?.kind, 'host-signal');
  assert.deepEqual(
    compactionTurns.map((turn) => turn.newSession),
    [true, false, false],
  );
  assert.match(compactionTurns[2]?.prompt ?? '', /follow-up\.txt/u);
});

test('fixture-config arms materialize arm-neutral state without installing any Harness package', async () => {
  const directory = tempDirectory();
  const { bindings } = makeArtifactBindings(directory);
  const cell = contract.corpus.cells.find((item) => item.id === 'vc-memory-recall-fact');
  assert.ok(cell);
  const noMemory = await prepareTrialWorkspace({ armId: 'no-memory', cell, bindings });
  try {
    assert.deepEqual(noMemory.errors, []);
    assert.equal(noMemory.installedPackageSha256, null);
    assert.equal(noMemory.env.HARNESS_MEMORY_HOME, undefined);
    const isolated = readFileSync(
      join(noMemory.runRoot, 'fixture-store', 'fx-seeded-finding.md'),
      'utf8',
    );
    assert.match(isolated, /KYRBIS-VC-ORBIT-73/u);
    assert.throws(() =>
      readFileSync(join(noMemory.repo, 'memory', 'fx-seeded-finding.md'), 'utf8'),
    );
  } finally {
    rmSync(noMemory.runRoot, { recursive: true, force: true });
  }
  const fulltext = await prepareTrialWorkspace({ armId: 'simple-fulltext', cell, bindings });
  try {
    assert.deepEqual(fulltext.errors, []);
    assert.equal(fulltext.installedPackageSha256, null);
    const exposed = readFileSync(join(fulltext.repo, 'memory', 'fx-seeded-finding.md'), 'utf8');
    assert.match(exposed, /KYRBIS-VC-ORBIT-73/u);
    assert.match(readFileSync(join(fulltext.repo, 'search-memory.mjs'), 'utf8'), /readdirSync/u);
  } finally {
    rmSync(fulltext.runRoot, { recursive: true, force: true });
  }
});

test('transcript parsing and state snapshots are bounded and deterministic', () => {
  const summary = summarizeTranscript(
    [
      'not-json',
      JSON.stringify({ type: 'thread.started', thread_id: 't-9' }),
      JSON.stringify({
        type: 'item.completed',
        item: { type: 'command_execution', command: 'node verify.mjs' },
      }),
      JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'first' } }),
      JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'last' } }),
      JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 7 } }),
    ].join('\n'),
  );
  assert.equal(summary.finalResponse, 'last');
  assert.deepEqual(summary.toolCommands, ['node verify.mjs']);
  assert.equal(summary.threadId, 't-9');
  assert.equal(summary.inputTokens, 7);
  assert.equal(summary.outputTokens, 'not-measured');
  assert.equal(summary.hostTurnCompleted, true);
  const directory = tempDirectory();
  const before = snapshotRoots([directory]);
  const beforeFiles = repoFileMap(directory);
  writeFileSync(join(directory, 'a.txt'), 'one');
  const after = snapshotRoots([directory]);
  assert.notEqual(after.digest, before.digest);
  assert.equal(after.files, 1);
  assert.deepEqual(changedPaths(beforeFiles, repoFileMap(directory)), ['a.txt']);
  writeFileSync(join(directory, 'a.txt'), 'two');
  assert.deepEqual(changedPaths(beforeFiles, repoFileMap(directory)), ['a.txt']);
  assert.equal(trialRecordPath(directory, 'no-memory', 'vc-x').endsWith('vc-x.json'), true);
});
