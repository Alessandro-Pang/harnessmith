import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import { temporaryDirectory } from '../../../__tests__/run-fixture.js';
import { writeCandidateTarball } from '../../../__tests__/tarball-fixture.js';
import type { HostAdapter } from '../../../adapters/host-adapter.js';
import { evaluationFingerprint, repositoryRoot } from '../../../records/eval-fingerprint.js';
import { attemptDirectory } from '../../evidence/eval-suite-evidence.js';
import { evaluationRegistry } from '../../registry/eval-suite-registry.js';
import { executeHostSuite } from '../host-suite-executor.js';

/**
 * Regression: `behavior:memory-autopilot-unprompted` is adapter-declared
 * unsupported (forced-compaction instrumentation is unavailable on the OpenCode
 * run contract). A full-selection suite must classify it suite-owned
 * `evaluator-inconclusive` with zero host attempts, an `unsupported.json`
 * declaration, and no evidence reference — never a counted host attempt.
 */
const UNSUPPORTED_CASE_ID = 'behavior:memory-autopilot-unprompted';

function suiteOptions() {
  const directory = temporaryDirectory();
  const packageArtifact = join(directory, 'candidate.tgz');
  writeCandidateTarball(packageArtifact, repositoryRoot);
  return {
    packageArtifact,
    expectedPackageSha256: evaluationFingerprint(packageArtifact).packageArtifactSha256,
    model: 'fixture-model',
    concurrency: 3,
    scenarioBudgetMs: 900_000,
    matrixBudgetMs: 3_600_000,
    maxOutputBytes: 1_048_576,
    outputDir: join(directory, 'evidence'),
  };
}

/** Deterministic OpenCode stand-in: records host invocations, never calls a model. */
function spyOpenCodeAdapter(retryCaseId: string): { adapter: HostAdapter; calls: string[] } {
  const calls: string[] = [];
  const adapter: HostAdapter = {
    id: 'opencode',
    reasoningEffort: 'medium',
    probe: async () => ({ available: true, version: 'mock 2.3.2' }),
    execute: async (entry, attempt) => {
      calls.push(`${entry.id}#${attempt.attempt}`);
      if (entry.id === retryCaseId && attempt.attempt === 1) {
        return { outcome: 'infra-inconclusive', termination: 'transport-failure' };
      }
      return { outcome: 'evaluator-inconclusive', termination: 'evidence-inconclusive' };
    },
  };
  return { adapter, calls };
}

test('OpenCode full selection keeps the declared unsupported case suite-owned with zero host attempts', async () => {
  const entries = evaluationRegistry();
  const unsupported = entries.find((entry) => entry.id === UNSUPPORTED_CASE_ID);
  assert.ok(unsupported);
  const retryEntry = entries.find(
    (entry) => entry.family === 'behavior' && entry.id !== UNSUPPORTED_CASE_ID,
  );
  assert.ok(retryEntry);
  const options = suiteOptions();
  const { adapter, calls } = spyOpenCodeAdapter(retryEntry.id);
  const summary = await executeHostSuite(adapter, options);

  // The declared unsupported case never reaches the adapter.
  assert.ok(
    !calls.some((call) => call.startsWith(`${UNSUPPORTED_CASE_ID}#`)),
    'unsupported case must not invoke the host adapter',
  );
  const result = summary.results.find((item) => item.scenarioId === UNSUPPORTED_CASE_ID);
  assert.ok(result);
  assert.equal(result.outcome, 'evaluator-inconclusive');
  assert.equal(result.termination, 'semantic-review-required');
  assert.equal(result.attempts, 0);
  assert.equal(result.transportFailures, 0);
  assert.equal(result.recordRef, undefined);
  assert.equal(result.evidenceError, undefined);
  const directory = attemptDirectory(options.outputDir, unsupported, 1);
  assert.ok(existsSync(join(directory, 'unsupported.json')));
  const declaration = JSON.parse(readFileSync(join(directory, 'unsupported.json'), 'utf8'));
  assert.equal(declaration.scenarioId, UNSUPPORTED_CASE_ID);
  assert.equal(declaration.adapter, 'opencode');
  assert.equal(declaration.selection, 'full');

  // Full selection is not weakened: every registry case stays in the summary.
  assert.equal(summary.selection?.mode, 'full');
  assert.deepEqual(summary.selection?.unsupportedCaseIds, [UNSUPPORTED_CASE_ID]);
  assert.deepEqual(
    summary.selection?.supportedCaseIds,
    entries.filter((entry) => entry.id !== UNSUPPORTED_CASE_ID).map((entry) => entry.id),
  );
  assert.equal(summary.results.length, entries.length);
  assert.equal(summary.result, 'inconclusive');

  // Supported cases keep host attempts and transport retry behavior.
  for (const entry of entries) {
    if (entry.id === UNSUPPORTED_CASE_ID) continue;
    const item = summary.results.find((candidate) => candidate.scenarioId === entry.id);
    assert.ok(item, entry.id);
    assert.ok(item.attempts >= 1, entry.id);
    assert.ok(
      calls.some((call) => call.startsWith(`${entry.id}#`)),
      entry.id,
    );
  }
  const retried = summary.results.find((item) => item.scenarioId === retryEntry.id);
  assert.ok(retried);
  assert.equal(retried.attempts, 2);
  assert.equal(retried.transportFailures, 1);
});

test('OpenCode still rejects core selection because full mode is not weakened', async () => {
  const options = { ...suiteOptions(), selection: 'core' as const };
  const { adapter } = spyOpenCodeAdapter('behavior:progressive-disclosure');
  await assert.rejects(executeHostSuite(adapter, options), /declares no core subset/u);
  assert.equal(existsSync(options.outputDir), false);
});
