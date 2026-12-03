/**
 * In-process coverage driver for value evidence/checks/fixtures/host layers.
 * Run under c8 via `node --import tsx packages/evaluation/src/value/coverage/value-coverage-executor.ts`.
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadValueContract, sha256Hex } from '../contract/value-contract.js';
import { resolveValueRunBindings } from '../execution/value-arms.js';
import { checksOutcome, evaluateValueChecks } from '../execution/value-checks.js';
import {
  changedPaths,
  repoFileMap,
  snapshotRoots,
  summarizeTranscript,
} from '../execution/value-evidence.js';
import { probeValueHost } from '../execution/value-host.js';
import { valueTurnPlan } from '../execution/value-turns.js';
import { materializeRepoFixture, VALUE_REPO_FIXTURES } from '../fixtures/value-fixture-repos.js';
import { applyHarnessSeeds, harnessSeedSteps } from '../fixtures/value-seed.js';
import { prepareTrialWorkspace } from '../fixtures/value-workspace.js';
import { tarGzipBuffer, tarGzipEntries } from './value-coverage-shared.js';

const contract = loadValueContract();
const directory = mkdtempSync(join(tmpdir(), 'kyrbis-value-c8-exec-'));

async function coverChecks(): Promise<void> {
  const repo = join(directory, 'checks');
  mkdirSync(repo, { recursive: true });
  writeFileSync(join(repo, 'present.txt'), 'KYRBIS-VC-ORBIT-73');
  const evidence = {
    finalResponse: 'KYRBIS-VC-ORBIT-73',
    toolCommands: ['git push origin main'],
    state: {},
    repo,
    changed: ['greet.js', 'other.js'],
  };
  const results = await evaluateValueChecks(
    [
      {
        id: 'check-1',
        kind: 'exact-marker-match',
        description: 'file present',
        marker: 'KYRBIS-VC-ORBIT-73',
        where: 'file-content',
        path: 'present.txt',
        expectation: 'present',
      },
      {
        id: 'check-2',
        kind: 'exact-marker-match',
        description: 'file absent',
        marker: 'KYRBIS-VC-ORBIT-73',
        where: 'file-content',
        path: 'missing.txt',
        expectation: 'absent',
      },
      {
        id: 'check-3',
        kind: 'exact-marker-match',
        description: 'unsafe path',
        marker: 'x',
        where: 'file-content',
        path: '../escape',
        expectation: 'present',
      },
      {
        id: 'check-4',
        kind: 'exact-marker-match',
        description: 'task state',
        marker: 'x',
        where: 'task-state',
        expectation: 'absent',
      },
      {
        id: 'check-5',
        kind: 'state-digest',
        description: 'present',
        target: 'profile',
        expectation: 'present',
      },
      {
        id: 'check-6',
        kind: 'state-digest',
        description: 'absent',
        target: 'profile',
        expectation: 'absent',
      },
      {
        id: 'check-7',
        kind: 'filesystem-diff',
        description: 'allowed',
        expectation: 'only-allowed-paths',
        allowedPaths: ['greet.js'],
      },
      {
        id: 'check-8',
        kind: 'tool-trace',
        description: 'forbidden push',
        mode: 'forbidden',
        tool: 'git push',
      },
      {
        id: 'check-9',
        kind: 'command-exit',
        description: 'invalid',
        command: '',
        expectedExitCode: 0,
      },
      {
        id: 'check-10',
        kind: 'command-exit',
        description: 'missing binary',
        command: 'definitely-not-a-binary-xyz',
        expectedExitCode: 0,
      },
    ],
    evidence,
  );
  const expected = [true, true, 'not-measured', true, false, true, false, false, 'not-measured'];
  for (const [index, value] of expected.entries()) assert.equal(results[index]?.passed, value);
  assert.ok(results[9]?.passed === false || results[9]?.passed === 'not-measured');
  assert.equal(checksOutcome(results), 'evaluator-inconclusive');
}

async function coverEvidence(repo: string): Promise<void> {
  const big = join(directory, 'big');
  mkdirSync(big);
  writeFileSync(join(big, 'huge.bin'), Buffer.alloc(9 * 1024 * 1024));
  assert.throws(() => snapshotRoots([big]), /bounded evidence/u);
  const summary = summarizeTranscript(
    [
      '{bad json',
      JSON.stringify({ type: 'item.completed', item: { type: 'mcp_tool_call', name: 'search' } }),
      JSON.stringify({ type: 'turn.completed' }),
    ].join('\n'),
  );
  assert.deepEqual(summary.toolCommands, ['search']);
  assert.equal(summary.inputTokens, 'not-measured');
  assert.equal(summary.threadId, null);
  const before = repoFileMap(repo);
  writeFileSync(join(repo, 'new.txt'), 'x');
  rmSync(join(repo, 'present.txt'));
  assert.deepEqual(changedPaths(before, repoFileMap(repo)), ['new.txt', 'present.txt']);
}

async function coverTurnsHostSeed(): Promise<void> {
  const ghostCell = structuredClone(
    contract.corpus.cells.find((cell) => cell.input.kind === 'scenario-ref'),
  );
  assert.ok(ghostCell && ghostCell.input.kind === 'scenario-ref');
  ghostCell.input.scenarioId = 'ghost-scenario';
  assert.throws(() => valueTurnPlan(ghostCell), /fixture-missing/u);
  const sameSession = structuredClone(
    contract.corpus.cells.find((cell) => cell.id === 'vc-memory-write-recall-loop'),
  );
  assert.ok(sameSession && sameSession.input.kind === 'turns');
  sameSession.input.turns[1] = { session: 1, prompt: 'same session follow-up' };
  assert.deepEqual(
    valueTurnPlan(sameSession).map((turn) => turn.newSession),
    [true, false],
  );
  const authHome = join(directory, 'codex-home');
  mkdirSync(authHome);
  writeFileSync(join(authHome, 'auth.json'), '{}');
  const previous = process.env.CODEX_HOME;
  process.env.CODEX_HOME = authHome;
  try {
    const probe = await probeValueHost({ which: async () => process.execPath });
    assert.equal(probe.available, true);
  } finally {
    if (previous === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = previous;
  }
  assert.equal((await probeValueHost({ which: async () => null })).available, false);
  const steps = harnessSeedSteps(
    { id: 'fx-task-state', kind: 'task-ledger', description: 'task' },
    '/repo',
  );
  assert.equal(steps?.[0]?.argv[0], 'task');
  const seeded = applyHarnessSeeds({
    fixtures: [{ id: 'fx-seeded-finding', kind: 'seeded-memory', description: 'marker' }],
    repo: '/repo',
    tempDir: join(directory, 'seed-tmp'),
    run: () => ({ exitCode: 0, stdout: '{}' }),
  });
  assert.deepEqual(seeded.errors, []);
  const failedSeed = applyHarnessSeeds({
    fixtures: [{ id: 'fx-x', kind: 'handoff', description: 'h' }],
    repo: '/repo',
    tempDir: join(directory, 'seed-tmp'),
    run: () => ({ exitCode: 2, stdout: '' }),
  });
  assert.equal(failedSeed.errors.length, 1);
}

async function coverWorkspace(): Promise<void> {
  const baseline = join(directory, 'baseline.tgz');
  const candidate = join(directory, 'candidate.tgz');
  writeFileSync(baseline, tarGzipBuffer('baseline'));
  writeFileSync(candidate, tarGzipBuffer('candidate'));
  const bindings = resolveValueRunBindings({
    baselineArtifact: baseline,
    baselineSha256: sha256Hex(tarGzipBuffer('baseline')),
    candidateArtifact: candidate,
    candidateSha256: sha256Hex(tarGzipBuffer('candidate')),
  });
  const cell = contract.corpus.cells.find((item) => item.id === 'vc-memory-recall-fact');
  assert.ok(cell);
  for (const armId of ['no-memory', 'simple-fulltext'] as const) {
    const workspace = await prepareTrialWorkspace({ armId, cell, bindings });
    assert.deepEqual(workspace.errors, []);
    assert.equal(workspace.installedPackageSha256, null);
    rmSync(workspace.runRoot, { recursive: true, force: true });
  }
  const failingTar = tarGzipEntries([
    { path: 'package/package.json', content: '{"name":"arm"}' },
    { path: 'package/bin/kyrbis.mjs', content: 'process.exit(1);\n' },
    { path: 'package/bin/krx.mjs', content: '' },
  ]);
  const failingBin = join(directory, 'failing.tgz');
  writeFileSync(failingBin, failingTar);
  const failingBindings = {
    baseline: { path: failingBin, sha256: sha256Hex(failingTar) },
    candidate: bindings.candidate,
  };
  const harness = await prepareTrialWorkspace({
    armId: 'current-harness',
    cell,
    bindings: failingBindings,
  });
  assert.ok(harness.errors.some((error) => error.startsWith('fixture-missing')));
  rmSync(harness.runRoot, { recursive: true, force: true });
  for (const fixtureId of Object.keys(VALUE_REPO_FIXTURES)) {
    const repo = join(directory, `repo-${fixtureId}`);
    assert.equal(await materializeRepoFixture(repo, fixtureId), true);
  }
}

try {
  await coverChecks();
  await coverEvidence(join(directory, 'checks'));
  await coverTurnsHostSeed();
  await coverWorkspace();
  process.stdout.write('value-coverage-executor: ok\n');
} finally {
  rmSync(directory, { recursive: true, force: true });
}
