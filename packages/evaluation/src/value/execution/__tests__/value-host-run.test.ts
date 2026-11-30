import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, test } from 'vitest';
import { makeArtifactBindings } from '../../__tests__/value-four-arm-fixture.js';
import type { TrialWorkspace } from '../../fixtures/value-workspace.js';
import { valueArmBinding } from '../value-arms.js';
import { probeValueHost } from '../value-host.js';
import { readTrialRecords } from '../value-record.js';
import { executeValueReport, executeValueRun } from '../value-run.js';

function tempDirectory(): string {
  const path = mkdtempSync(join(tmpdir(), 'kyrbis-value-run-'));
  onTestFinished(() => rmSync(path, { force: true, recursive: true }));
  return path;
}

function fakePrepare(
  directory: string,
  bindings: ReturnType<typeof makeArtifactBindings>['bindings'],
) {
  return async (input: {
    armId: 'no-memory' | 'simple-fulltext' | 'current-harness' | 'final-candidate';
  }): Promise<TrialWorkspace> => {
    const runRoot = mkdtempSync(join(directory, 'ws-'));
    const repo = join(runRoot, 'repo');
    mkdirSync(repo, { recursive: true });
    const harnessArm = input.armId === 'current-harness' || input.armId === 'final-candidate';
    return {
      runRoot,
      repo,
      env: {},
      installedPackageSha256: harnessArm
        ? valueArmBinding(input.armId, bindings).boundSha256
        : null,
      stateRoots: {},
      errors: [],
    };
  };
}

const completedOk = async () => ({
  kind: 'completed' as const,
  exitCode: 0 as const,
  stdout: [
    JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'ok' } }),
    JSON.stringify({ type: 'turn.completed' }),
  ].join('\n'),
  stderr: '',
});

test('host probe distinguishes missing binary, failed version probe, and missing credentials', async () => {
  assert.deepEqual(await probeValueHost({ which: async () => null }), {
    available: false,
    hostId: 'codex',
    reason: 'transport-unavailable',
  });
  assert.deepEqual(
    await probeValueHost({
      which: async () => '/usr/bin/codex',
      version: async () => {
        throw new Error('probe failed');
      },
    }),
    { available: false, hostId: 'codex', reason: 'transport-unavailable' },
  );
  assert.deepEqual(
    await probeValueHost({
      which: async () => '/usr/bin/codex',
      version: async () => 'codex 1.2.3',
      authExists: () => false,
    }),
    { available: false, hostId: 'codex', reason: 'host-auth-missing' },
  );
  assert.deepEqual(
    await probeValueHost({
      which: async () => '/usr/bin/codex',
      version: async () => 'codex 1.2.3',
      authExists: () => true,
    }),
    { available: true, hostId: 'codex', hostVersion: 'codex 1.2.3' },
  );
});

test('host probe default version and auth paths fail closed on real evidence', async () => {
  // The default version probe runs the resolved executable's real --version; node itself is a
  // safe stand-in for the Codex binary, so no real Host is contacted.
  const probed = await probeValueHost({
    which: async () => process.execPath,
    authExists: () => true,
  });
  assert.equal(probed.available, true);
  if (probed.available) assert.match(probed.hostVersion, /^v\d+/u);
  // A resolved path that cannot execute fails closed through the version-probe catch.
  assert.deepEqual(await probeValueHost({ which: async () => '/nonexistent/kyrbis-codex-probe' }), {
    available: false,
    hostId: 'codex',
    reason: 'transport-unavailable',
  });
  // The default auth detection reads CODEX_HOME/auth.json.
  const previous = process.env.CODEX_HOME;
  const home = tempDirectory();
  try {
    process.env.CODEX_HOME = home;
    assert.deepEqual(
      await probeValueHost({
        which: async () => process.execPath,
        version: async () => 'codex 1.2.3',
      }),
      { available: false, hostId: 'codex', reason: 'host-auth-missing' },
    );
    writeFileSync(join(home, 'auth.json'), '{}');
    assert.deepEqual(
      await probeValueHost({
        which: async () => process.execPath,
        version: async () => 'codex 1.2.3',
      }),
      { available: true, hostId: 'codex', hostVersion: 'codex 1.2.3' },
    );
  } finally {
    if (previous === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = previous;
  }
});

test('in-process run without a Host writes only not-measured evidence', async () => {
  const directory = tempDirectory();
  const { options } = makeArtifactBindings(directory);
  const outputDir = join(directory, 'runs');
  const { report, hostAvailable } = await executeValueRun({
    ...options,
    model: 'test-model',
    outputDir,
    probe: async () => ({ available: false, hostId: 'codex', reason: 'host-auth-missing' }),
  });
  assert.equal(hostAvailable, false);
  assert.equal(report.result, 'inconclusive');
  const records = readTrialRecords(outputDir);
  assert.equal(records.length, 80);
  assert.ok(records.every((record) => record.outcome === 'not-measured'));
  assert.ok(records.every((record) => record.reasonCode === 'host-auth-missing'));
  assert.ok(records.every((record) => record.attempts === 0));
  assert.ok(existsSync(join(outputDir, 'value-report.json')));
  await assert.rejects(
    executeValueRun({
      ...options,
      model: 'test-model',
      outputDir,
      probe: async () => ({ available: false, hostId: 'codex', reason: 'transport-unavailable' }),
    }),
    /EEXIST/u,
  );
  await assert.rejects(
    executeValueRun({
      ...options,
      model: 'test-model',
      outputDir: 'relative',
      probe: async () => ({ available: false, hostId: 'codex', reason: 'transport-unavailable' }),
    }),
    /absolute/u,
  );
});

test('a full four-arm run with injected transport produces bound records and a rebuildable report', async () => {
  const directory = tempDirectory();
  const { options } = makeArtifactBindings(directory);
  const outputDir = join(directory, 'runs');
  const { report, hostAvailable } = await executeValueRun({
    ...options,
    model: 'test-model',
    outputDir,
    concurrency: 3,
    probe: async () => ({ available: true, hostId: 'codex', hostVersion: 'codex-test 9.9.9' }),
    executorOverrides: {
      prepare: fakePrepare(directory, makeArtifactBindings(directory).bindings),
      runProcess: completedOk,
    },
  });
  assert.equal(hostAvailable, true);
  const records = readTrialRecords(outputDir);
  assert.equal(records.length, 80);
  assert.ok(records.every((record) => record.outcome !== 'not-measured'));
  assert.ok(records.every((record) => record.hostVersion === 'codex-test 9.9.9'));
  assert.ok(records.every((record) => record.cost.judgeCalls === 0));
  const harnessRecords = records.filter((record) => record.armId === 'current-harness');
  assert.ok(harnessRecords.every((record) => record.candidateBinding === 'baseline-artifact'));
  assert.ok(['measured', 'inconclusive'].includes(report.result));
  assert.equal(report.arms.length, 4);
  const rebuilt = executeValueReport({ ...options, model: 'test-model', runsDir: outputDir });
  assert.equal(rebuilt.result, report.result);
  assert.equal(rebuilt.contract.corpusDigest, report.contract.corpusDigest);
  assert.throws(
    () => executeValueReport({ ...options, model: 'test-model', runsDir: 'relative' }),
    /absolute/u,
  );
});

test('circuit-open runs record infra-blocked trials instead of fabricated behavior results', async () => {
  const directory = tempDirectory();
  const { options } = makeArtifactBindings(directory);
  const outputDir = join(directory, 'runs');
  const { report } = await executeValueRun({
    ...options,
    model: 'test-model',
    outputDir,
    probe: async () => ({ available: true, hostId: 'codex', hostVersion: 'codex-test 9.9.9' }),
    executorOverrides: {
      prepare: fakePrepare(directory, makeArtifactBindings(directory).bindings),
      runProcess: async () => ({ kind: 'transport-failure', reason: 'connection' }),
    },
  });
  assert.equal(report.result, 'inconclusive');
  const records = readTrialRecords(outputDir);
  assert.equal(records.length, 80);
  const blocked = records.filter((record) => record.outcome === 'infra-blocked');
  const inconclusive = records.filter((record) => record.outcome === 'infra-inconclusive');
  assert.ok(blocked.length >= 70);
  assert.ok(inconclusive.length >= 1);
  assert.ok(records.every((record) => record.reasonCode === 'transport-unavailable'));
  assert.ok(records.every((record) => record.outcome !== 'passed'));
  assert.equal(report.negativeTransfer.status, 'inconclusive');
  for (const arm of report.arms) {
    assert.equal(arm.original.product.successRate, null);
    assert.equal(arm.heldOut.product.successRate, null);
  }
});
