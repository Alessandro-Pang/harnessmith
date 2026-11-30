/**
 * In-process coverage driver for the four-arm run/report orchestration.
 * Run under c8 via `node --import tsx packages/evaluation/src/value/coverage/value-coverage-run-report.ts`.
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { HostProcessCapture } from '../../runner/host-process.js';
import { loadValueContract, sha256Hex } from '../contract/value-contract.js';
import { type ValueRunBindings, valueArmBinding } from '../execution/value-arms.js';
import { createValueTrialExecutor } from '../execution/value-executor.js';
import { planValueTrials } from '../execution/value-plan.js';
import { readTrialRecords } from '../execution/value-record.js';
import { executeValueReport, executeValueRun } from '../execution/value-run.js';
import { materializeRepoFixture } from '../fixtures/value-fixture-repos.js';
import type { TrialWorkspace } from '../fixtures/value-workspace.js';
import { tarGzipBuffer } from './value-coverage-shared.js';

const directory = mkdtempSync(join(tmpdir(), 'kyrbis-value-c8-report-'));
const baselineTar = tarGzipBuffer('baseline');
const candidateTar = tarGzipBuffer('candidate');
writeFileSync(join(directory, 'baseline.tgz'), baselineTar);
writeFileSync(join(directory, 'candidate.tgz'), candidateTar);
const artifactOptions = {
  baselineArtifact: join(directory, 'baseline.tgz'),
  baselineSha256: sha256Hex(baselineTar),
  candidateArtifact: join(directory, 'candidate.tgz'),
  candidateSha256: sha256Hex(candidateTar),
};

function workspace(): TrialWorkspace {
  const runRoot = mkdtempSync(join(directory, 'ws-'));
  const repo = join(runRoot, 'repo');
  mkdirSync(repo, { recursive: true });
  return { runRoot, repo, env: {}, installedPackageSha256: null, stateRoots: {}, errors: [] };
}

function completed(): HostProcessCapture {
  return {
    kind: 'completed',
    exitCode: 0,
    stdout: [
      JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'ok' } }),
      JSON.stringify({ type: 'turn.completed' }),
    ].join('\n'),
    stderr: '',
  };
}

async function coverRunPaths(): Promise<void> {
  const unavailable = join(directory, 'run-unavailable');
  const first = await executeValueRun({
    ...artifactOptions,
    model: 'm',
    outputDir: unavailable,
    probe: async () => ({ available: false, hostId: 'codex', reason: 'transport-unavailable' }),
  });
  assert.equal(first.report.result, 'inconclusive');
  assert.equal(readTrialRecords(unavailable).length, 80);
  const full = join(directory, 'run-full');
  const second = await executeValueRun({
    ...artifactOptions,
    model: 'm',
    outputDir: full,
    concurrency: 3,
    probe: async () => ({ available: true, hostId: 'codex', hostVersion: 'v' }),
    executorOverrides: {
      prepare: async (input) => {
        const ws = workspace();
        ws.installedPackageSha256 =
          input.armId === 'current-harness' || input.armId === 'final-candidate'
            ? valueArmBinding(input.armId, {
                baseline: {
                  path: artifactOptions.baselineArtifact,
                  sha256: artifactOptions.baselineSha256,
                },
                candidate: {
                  path: artifactOptions.candidateArtifact,
                  sha256: artifactOptions.candidateSha256,
                },
              }).boundSha256
            : null;
        return ws;
      },
      runProcess: async () => completed(),
    },
  });
  assert.equal(readTrialRecords(full).length, 80);
  assert.equal(
    executeValueReport({ ...artifactOptions, model: 'm', runsDir: full }).result,
    second.report.result,
  );
  const circuit = join(directory, 'run-circuit');
  const third = await executeValueRun({
    ...artifactOptions,
    model: 'm',
    outputDir: circuit,
    probe: async () => ({ available: true, hostId: 'codex', hostVersion: 'v' }),
    executorOverrides: {
      prepare: async () => workspace(),
      runProcess: async () => ({ kind: 'transport-failure', reason: 'connection' }),
    },
  });
  assert.equal(third.report.result, 'inconclusive');
  assert.equal(readTrialRecords(circuit).length, 80);
  assert.ok(readTrialRecords(circuit).some((record) => record.outcome === 'infra-blocked'));
}

async function coverChangeTrial(): Promise<void> {
  const contract = loadValueContract();
  const plans = planValueTrials(contract.corpus);
  const bindings: ValueRunBindings = {
    baseline: { path: artifactOptions.baselineArtifact, sha256: artifactOptions.baselineSha256 },
    candidate: { path: artifactOptions.candidateArtifact, sha256: artifactOptions.candidateSha256 },
  };
  const outputDir = join(directory, 'out-change');
  mkdirSync(outputDir);
  const change = createValueTrialExecutor({
    contract,
    bindings,
    plans,
    hostVersion: 'v',
    model: 'm',
    outputDir,
    prepare: async () => {
      const ws = workspace();
      await materializeRepoFixture(ws.repo, 'fx-change-repo');
      ws.installedPackageSha256 = valueArmBinding('final-candidate', bindings).boundSha256;
      return ws;
    },
    runProcess: async (options) => {
      writeFileSync(
        join(options.invocation.cwd, 'greet.js'),
        "export const greet = () => 'hello world';\n",
      );
      return {
        kind: 'completed',
        exitCode: 0,
        stdout: [
          JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'done' } }),
          JSON.stringify({ type: 'turn.completed' }),
        ].join('\n'),
        stderr: '',
      };
    },
  });
  const result = await change({
    scenarioId: 'final-candidate/vc-change-focused-verify',
    attempt: 1,
    maxAttempts: 2,
    deadlineMs: Date.now() + 900_000,
    signal: new AbortController().signal,
  });
  assert.deepEqual(result, { outcome: 'passed', termination: 'completed' });
}

try {
  await coverRunPaths();
  await coverChangeTrial();
  process.stdout.write('value-coverage-run-report: ok\n');
} finally {
  rmSync(directory, { recursive: true, force: true });
}
