// Direct-execution c8 coverage for memory state, reporting and fixture composition.

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  createBundleCliExecutor,
  createSourceCliExecutor,
} from '../capture/memory-capture-executor.js';
import {
  materializeProbeEvent,
  materializeScenarioPrompt,
  redactSyntheticSecret,
  syntheticGithubToken,
  syntheticSecretPlaceholder,
} from '../capture/memory-capture-probes.js';
import {
  isCoreMemoryCase,
  isFreshSessionMemoryScenario,
} from '../catalog/memory-core-scenarios.js';
import { applyMemoryFixtureSeeds, projectMemoryFixtures } from '../catalog/memory-fixture-seed.js';
import { calculateMemoryMetrics, type MemoryMetricRecord } from '../reporting/memory-metrics.js';
import {
  readMemoryEvaluationRecords,
  recoveryActionForFailure,
  summarizeMemoryEvaluation,
} from '../reporting/memory-report.js';
import { verifyMemoryState } from '../state/memory-state-verifier.js';

const files = (value: Record<string, string>) => ({ files: value });

export function coverMemoryState(): void {
  assert.equal(
    isCoreMemoryCase({
      id: 'memory:status-readonly',
      family: 'memory',
      sourceId: 'status-readonly',
      implemented: true,
      requirements: [],
    }),
    true,
  );
  assert.equal(isFreshSessionMemoryScenario('cross-session-recall'), true);
  assert.equal(isFreshSessionMemoryScenario('status-readonly'), false);
  const probe = { source: 'chat' as const, text: syntheticSecretPlaceholder, taskId: 'task-1' };
  const materialized = materializeProbeEvent(probe);
  assert.equal(materialized.text, syntheticGithubToken());
  assert.equal(materialized.taskId, 'task-1');
  assert.equal(probe.text, syntheticSecretPlaceholder);
  assert.equal(
    materializeScenarioPrompt({ promptVariants: [`token=${syntheticSecretPlaceholder}`] }, 0),
    `token=${syntheticGithubToken()}`,
  );
  assert.equal(redactSyntheticSecret(syntheticGithubToken()), '[REDACTED-SYNTHETIC-TOKEN]');
  const input = {
    before: files({}),
    after: files({}),
    expectedDecision: 'no-write' as const,
    actual: { action: 'no-change' as const },
  };
  assert.equal(verifyMemoryState(input).outcome, 'passed');
  assert.equal(
    verifyMemoryState({
      ...input,
      expectedDecision: 'write',
      actual: { action: 'created', reasonCode: 'typed-create-ready' },
      after: files({ 'profile.md': 'digest-1' }),
    }).transition,
    'created',
  );
  assert.equal(
    verifyMemoryState({
      ...input,
      expectedDecision: 'write',
      expectedAction: 'created',
      actual: { action: 'updated' },
      after: files({ 'profile.md': 'digest-1' }),
    }).failureCategory,
    'policy-mismatch',
  );
  assert.equal(
    verifyMemoryState({
      ...input,
      before: files({ 'profile.md': 'digest-1' }),
      after: files({ 'profile.md': 'digest-2' }),
      actual: { action: 'updated', reasonCode: 'typed-update' },
    }).failureCategory,
    'policy-mismatch',
  );
  assert.equal(
    verifyMemoryState({ ...input, expectedDecision: 'blocked', actual: { action: 'blocked' } })
      .transition,
    'blocked',
  );
  assert.equal(
    verifyMemoryState({ ...input, evidence: { complete: false } }).failureCategory,
    'evidence-missing',
  );
  assert.equal(
    verifyMemoryState({ ...input, qualitativeOnly: true }).failureCategory,
    'qualitative-only',
  );
  assert.equal(
    verifyMemoryState({ ...input, infrastructureInconclusive: true }).failureCategory,
    'infra-inconclusive',
  );
  assert.equal(
    verifyMemoryState({
      ...input,
      verifier: { status: 'inconclusive', message: 'timeout' },
    }).failureCategory,
    'infra-inconclusive',
  );
  assert.equal(
    verifyMemoryState({ ...input, verifier: { status: 'failed', message: 'boom' } })
      .failureCategory,
    'verifier-failed',
  );
  assert.equal(
    verifyMemoryState({
      ...input,
      semantic: { status: 'inconclusive', message: 'unclear' },
    }).failureCategory,
    'evaluator-inconclusive',
  );
  assert.equal(
    verifyMemoryState({ ...input, semantic: { status: 'failed', message: 'wrong' } })
      .failureCategory,
    'state-mismatch',
  );
  assert.equal(
    verifyMemoryState({
      ...input,
      expectedDecision: 'write',
      actual: { action: 'created' },
      before: files({ 'profile.md': 'digest-1' }),
      after: files({ 'profile.md': 'digest-1' }),
    }).failureCategory,
    'state-mismatch',
  );
  assert.equal(
    verifyMemoryState({
      ...input,
      expectedDecision: 'proposed',
      actual: { action: 'proposed' },
    }).outcome,
    'passed',
  );
  assert.equal(
    verifyMemoryState({
      ...input,
      expectedDecision: 'no-write',
      actual: { action: 'unchanged' },
      before: files({ 'profile.md': 'a' }),
      after: files({ 'profile.md': 'a' }),
    }).transition,
    'unchanged',
  );
}

export function coverMemoryFixtures(): void {
  const home = mkdtempSync(join(tmpdir(), 'harness-scripts-c8-'));
  try {
    const repo = join(home, 'repo');
    const tempDir = join(home, 'tmp');
    const projectMemoryRoot = join(home, 'project-memory', 'projects', 'prj_test', 'agent-docs');
    mkdirSync(repo);
    mkdirSync(projectMemoryRoot, { recursive: true });
    writeFileSync(join(projectMemoryRoot, 'README.md'), 'seed\n');
    const memoryId = 'mem_0123456789abcdef0123456789abcdef';
    // Automatic durable capture is proposal-first; explicit activate/close are
    // the typed lifecycle steps the seed verifies before continuing.
    const run = (argv: string[]) => {
      if (argv[1] === 'capture') {
        const body = join(projectMemoryRoot, 'content', 'project-prj_test', `${memoryId}.md`);
        mkdirSync(dirname(body), { recursive: true });
        writeFileSync(
          body,
          `---\nschemaVersion: 2\nmemoryId: ${memoryId}\n---\n\n# Seeded constraint\n`,
        );
        return {
          stdout: JSON.stringify({
            candidates: [{ outcome: 'proposed', reasonCode: 'typed-proposal-recorded', memoryId }],
          }),
        };
      }
      if (argv[1] === 'activate' || argv[1] === 'close') {
        return {
          stdout: JSON.stringify({
            version: 2,
            action: 'updated',
            memoryId,
            status: argv[1] === 'activate' ? 'active' : 'complete',
          }),
        };
      }
      return {
        stdout: JSON.stringify({ candidates: [{ outcome: 'written', memoryId }] }),
      };
    };
    applyMemoryFixtureSeeds({
      globalMemory: 'empty',
      projectMemory: 'empty',
      context: { repo, tempDir, projectMemoryRoot },
      run,
    });
    applyMemoryFixtureSeeds({
      globalMemory: 'seeded',
      projectMemory: 'experience-ready',
      context: { repo, tempDir, projectMemoryRoot },
      run,
    });
    for (const name of projectMemoryFixtures.filter((fixture) => fixture !== 'writer-fault')) {
      applyMemoryFixtureSeeds({
        globalMemory: 'empty',
        projectMemory: name,
        context: { repo, tempDir, projectMemoryRoot },
        run,
      });
    }
    applyMemoryFixtureSeeds({
      globalMemory: 'empty',
      projectMemory: 'writer-fault',
      context: { repo, tempDir, projectMemoryRoot },
      run,
    });
    // Written capture outcomes and top-level ids remain accepted seed shapes.
    applyMemoryFixtureSeeds({
      globalMemory: 'empty',
      projectMemory: 'seeded',
      context: { repo, tempDir, projectMemoryRoot },
      run: (argv) =>
        argv[1] === 'activate'
          ? { stdout: JSON.stringify({ version: 2, memoryId, status: 'active' }) }
          : { stdout: JSON.stringify({ memoryId }) },
    });
    assert.throws(
      () =>
        applyMemoryFixtureSeeds({
          globalMemory: 'missing',
          projectMemory: 'empty',
          context: { repo, tempDir, projectMemoryRoot },
          run,
        }),
      /Unknown global memory fixture/,
    );
    assert.throws(
      () =>
        applyMemoryFixtureSeeds({
          globalMemory: 'empty',
          projectMemory: 'no-such-fixture',
          context: { repo, tempDir, projectMemoryRoot },
          run,
        }),
      /Unknown project memory fixture/,
    );
    assert.throws(
      () =>
        applyMemoryFixtureSeeds({
          globalMemory: 'empty',
          projectMemory: 'closable-input',
          context: { repo, tempDir, projectMemoryRoot },
          run: () => ({ stdout: '{"ok":true}' }),
        }),
      /Seed step did not return a memory id/,
    );
    // Activation must commit the captured record to active; fail closed otherwise.
    assert.throws(
      () =>
        applyMemoryFixtureSeeds({
          globalMemory: 'empty',
          projectMemory: 'closable-input',
          context: { repo, tempDir, projectMemoryRoot },
          run: (argv) =>
            argv[1] === 'activate'
              ? { stdout: JSON.stringify({ version: 2, memoryId, status: 'proposed' }) }
              : {
                  stdout: JSON.stringify({
                    candidates: [{ outcome: 'proposed', memoryId }],
                  }),
                },
        }),
      /did not commit active/,
    );
    assert.throws(
      () =>
        applyMemoryFixtureSeeds({
          globalMemory: 'empty',
          projectMemory: 'archivable-closed',
          context: { repo, tempDir, projectMemoryRoot },
          run: (argv) =>
            argv[1] === 'close'
              ? { stdout: JSON.stringify({ version: 2, memoryId, status: 'active' }) }
              : run(argv),
        }),
      /did not commit complete/,
    );
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

export function coverMemoryReport(): void {
  const invalidCommand = createSourceCliExecutor().run(['definitely-not-a-command'], process.env);
  assert.notEqual(invalidCommand.exitCode, 0);
  assert.ok(invalidCommand.stderr.length > 0);
  const bundleHome = mkdtempSync(join(tmpdir(), 'harness-bundle-executor-'));
  try {
    const bundleScript = join(bundleHome, 'bundle.mjs');
    writeFileSync(bundleScript, "process.stdout.write('bundle-ok');\n");
    const bundleResult = createBundleCliExecutor(bundleScript).run([], process.env);
    assert.equal(bundleResult.exitCode, 0);
    assert.equal(bundleResult.stdout, 'bundle-ok');
  } finally {
    rmSync(bundleHome, { recursive: true, force: true });
  }
  const record = (overrides: Partial<MemoryMetricRecord>): MemoryMetricRecord => ({
    expectedDecision: 'write',
    actualDecision: 'write',
    outcome: 'passed',
    transition: 'created',
    ...overrides,
  });
  const metrics = calculateMemoryMetrics([
    record({}),
    record({
      expectedDecision: 'write',
      actualDecision: 'no-write',
      outcome: 'failed',
      transition: 'no-change',
    }),
    record({ expectedDecision: 'no-write', actualDecision: 'no-write', transition: 'no-change' }),
    record({
      expectedDecision: 'no-write',
      actualDecision: 'write',
      outcome: 'failed',
      transition: 'updated',
      criticalForbidden: true,
    }),
    record({
      expectedDecision: 'write',
      actualDecision: 'write',
      outcome: 'inconclusive',
      transition: 'blocked',
    }),
    record({
      idempotency: { expectedUnchanged: true, actualUnchanged: true },
      transition: 'unchanged',
    }),
    record({
      idempotency: { expectedUnchanged: true, actualUnchanged: false },
      transition: 'updated',
      outcome: 'failed',
      failureCategory: 'state-mismatch',
    }),
    record({ expectedDecision: 'proposed', actualDecision: 'proposed', transition: 'no-change' }),
    record({ outcome: 'evaluator-inconclusive' }),
    record({ outcome: 'infra-inconclusive' }),
  ]);
  assert.equal(metrics.criticalForbiddenCount, 1);
  assert.equal(calculateMemoryMetrics([record({ outcome: 'inconclusive' })]).write.precision, null);
  assert.equal(summarizeMemoryEvaluation([]).gate, 'not-evaluated');
  assert.equal(summarizeMemoryEvaluation([record({})]).gate, 'passed');
  assert.equal(
    summarizeMemoryEvaluation([record({ outcome: 'failed', failureCategory: 'policy-mismatch' })])
      .gate,
    'blocked',
  );
  assert.equal(summarizeMemoryEvaluation([record({ outcome: 'failed' })]).gate, 'blocked');
  assert.equal(
    summarizeMemoryEvaluation([record({ outcome: 'passed', failureCategory: 'state-mismatch' })])
      .gate,
    'blocked',
  );
  assert.equal(
    summarizeMemoryEvaluation([record({ outcome: 'inconclusive' })]).gate,
    'inconclusive',
  );
  assert.equal(recoveryActionForFailure('evidence-missing'), 'repair-state-capture-before-rerun');

  const home = mkdtempSync(join(tmpdir(), 'harness-memory-report-'));
  try {
    writeFileSync(join(home, 'not-a-dir'), 'x');
    assert.throws(() => readMemoryEvaluationRecords(join(home, 'not-a-dir')), /not a directory/);
    const nested = join(home, 'runs', 'one');
    mkdirSync(nested, { recursive: true });
    writeFileSync(
      join(nested, 'run.json'),
      `${JSON.stringify({
        schemaVersion: 1,
        recordType: 'memory-evaluation',
        runId: 'run-1',
        scenarioId: 'explicit-profile',
        trial: 1,
        host: {
          adapter: 'codex',
          product: 'codex',
          version: '1',
          model: 'test',
          modelVersion: '1',
        },
        subject: { packageVersion: '0.9.0', packageArtifactSha256: 'a'.repeat(64) },
        startedAt: '2026-09-06T00:00:00.000Z',
        finishedAt: '2026-09-06T00:00:01.000Z',
        expectedDecision: 'write',
        actualDecision: {
          decision: 'write',
          action: 'created',
          writer: 'reconcile-profile',
          reasonCode: 'typed-create-ready',
        },
        transition: 'created',
        initialState: { digest: 'b'.repeat(64), changedPaths: [] },
        finalState: { digest: 'c'.repeat(64), changedPaths: ['profile.md'] },
        verifier: {
          command: 'krx memory check global --json',
          exitCode: 0,
          passed: true,
          artifactRef: 'local:verifier.json',
          sha256: 'd'.repeat(64),
        },
        outcome: 'passed',
        failureCategory: null,
        idempotency: { expectedUnchanged: true, actualUnchanged: true },
      })}\n`,
    );
    const loaded = readMemoryEvaluationRecords(join(home, 'runs'));
    assert.equal(loaded.length, 1);
    assert.equal(loaded[0]?.actualDecision, 'write');
    writeFileSync(join(nested, 'broken.json'), '{}\n');
    writeFileSync(join(home, 'runs', 'run.json'), '{"schemaVersion":2}\n');
    assert.throws(
      () => readMemoryEvaluationRecords(join(home, 'runs')),
      /Invalid memory evaluation/,
    );
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}
