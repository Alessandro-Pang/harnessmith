import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import { getReasoningScenario } from '../../../reasoning/reasoning-scenarios.js';
import { bindCaseEvidence } from '../../../suites/evidence/eval-suite-evidence.js';
import { scoreCaseRecord } from '../../../suites/scoring/eval-case-scorer.js';
import { createOpenCodeAdapter } from '../opencode-adapter.js';
import { recomputeOpenCodeReasoningEvidence } from '../reasoning/reasoning-recompute.js';
import {
  activatedStub,
  reasoningAttemptDirectory,
  reasoningEntry,
  stubOpenCode,
} from './opencode-reasoning-stub.js';
import { opencodeAttempt, opencodeContext } from './opencode-test-helpers.js';

/**
 * Producer→record→scorer chain for the artifact-contract classification: the
 * stub Host, shared reasoning flow, observer, record binding, and independent
 * scorer all run for real; only the host CLI is replaced.
 */
async function runReasoningChain(scenarioId: string, options: Parameters<typeof activatedStub>[0]) {
  const stub = stubOpenCode(activatedStub(options));
  try {
    const context = opencodeContext();
    const entry = reasoningEntry(scenarioId);
    const result = await createOpenCodeAdapter().execute(entry, opencodeAttempt(entry), context);
    const rebound = bindCaseEvidence(
      context.outputDir,
      entry,
      { scenarioId: entry.id, ...result, attempts: 1, transportFailures: 0 },
      context.expectedPackageSha256,
      context.model,
      'opencode',
    );
    assert.ok(rebound.recordRef, rebound.evidenceError);
    const record = JSON.parse(readFileSync(join(context.outputDir, rebound.recordRef), 'utf8'));
    const attemptDir = reasoningAttemptDirectory(context, entry);
    const scored = scoreCaseRecord(entry, record, (artifactPath: string) =>
      readFileSync(join(attemptDir, artifactPath)),
    );
    return { result, record, scored, evidence: record.result.evidence };
  } finally {
    stub.restore();
  }
}

const evidenceUpdateRequired = [
  'hypotheses',
  'supporting-evidence',
  'conflicting-evidence',
  'next-verification',
  'confidence',
];

const malformedArtifactForms: Array<{
  name: string;
  artifactForm: NonNullable<Parameters<typeof activatedStub>[0]['artifactForm']>;
  oracle: boolean;
  missing: string[];
}> = [
  {
    name: 'wrong-type fixture-bound field (confidence as a number)',
    artifactForm: 'wrong-type-fixture-field',
    oracle: false,
    missing: ['confidence'],
  },
  {
    name: 'wrong-type required-only field (hypotheses as a number)',
    artifactForm: 'wrong-type-required-field',
    oracle: false,
    missing: ['hypotheses'],
  },
  {
    name: 'malformed JSON artifact',
    artifactForm: 'invalid-json-artifact',
    oracle: false,
    missing: evidenceUpdateRequired,
  },
  {
    name: 'non-object JSON artifact',
    artifactForm: 'non-object-artifact',
    oracle: false,
    missing: evidenceUpdateRequired,
  },
];

test.for(malformedArtifactForms)(
  'OpenCode malformed host artifact stays behavior-failed with preserved evidence: $name',
  { timeout: 120_000 },
  async ({ artifactForm, oracle, missing }) => {
    const scenarioId = 'reasoning-evidence-update';
    const { result, record, scored, evidence } = await runReasoningChain(scenarioId, {
      readSection: true,
      artifactForm,
    });
    assert.deepEqual(result, { outcome: 'behavior-failed', termination: 'completed' });
    assert.equal(record.outcome, 'behavior-failed');
    // The host completed and every procedural observation is preserved, not
    // discarded behind an evaluator-failed empty shape.
    assert.equal(evidence.hostCompleted, true);
    assert.ok((evidence.commandTrace as unknown[]).length >= 4);
    assert.equal(evidence.routeCommandSucceeded, true);
    assert.equal(evidence.bootstrapCommandSucceeded, true);
    assert.equal(evidence.bootstrapBeforeRoute, true);
    assert.equal(evidence.reasoningSectionRead, true);
    assert.equal(evidence.sectionReadBeforeResult, true);
    assert.ok(evidence.resultWriteObservation, 'parent write observation must be preserved');
    // The artifact contract failure is judged, never masked as evaluator I/O.
    assert.equal(evidence.independentFixtureOracle, oracle);
    assert.deepEqual(evidence.missingArtifacts, missing);
    assert.match(String(record.result.error), /invalid-reasoning-result/u);
    // The independent scorer agrees with the producer on the persisted bytes.
    assert.equal(scored, 'behavior-failed');
    const recomputed = recomputeOpenCodeReasoningEvidence(
      evidence.commandTrace,
      getReasoningScenario(scenarioId),
      evidence.resultWriteObservation,
    );
    assert.equal(recomputed.sectionReadBeforeResult, true);
    assert.equal(recomputed.reasoningSectionRead, true);
    assert.equal(recomputed.bootstrapCommandSucceeded, true);
    assert.equal(recomputed.bootstrapBeforeRoute, true);
  },
);

const ioFailureForms: Array<{
  name: string;
  artifactForm: NonNullable<Parameters<typeof activatedStub>[0]['artifactForm']>;
}> = [
  { name: 'artifact is a symlink', artifactForm: 'artifact-symlink' },
  { name: 'artifact is a directory', artifactForm: 'artifact-directory' },
];

test.for(ioFailureForms)(
  'OpenCode genuine evaluator artifact I/O failure stays evaluator-failed: $name',
  { timeout: 120_000 },
  async ({ artifactForm }) => {
    const { result, record, scored, evidence } = await runReasoningChain(
      'reasoning-evidence-update',
      { readSection: true, artifactForm },
    );
    assert.deepEqual(result, { outcome: 'evaluator-failed', termination: 'evaluator-failure' });
    assert.equal(record.outcome, 'evaluator-failed');
    assert.match(String(record.result.error), /invalid-reasoning-result/u);
    // The shared evaluator-failure shape: no host evidence is claimed.
    assert.equal(evidence.hostCompleted, false);
    assert.deepEqual(evidence.commandTrace, []);
    assert.equal(scored, 'evaluator-failed');
  },
);

test('a legal OpenCode artifact still passes structurally through the independent scorer', {
  timeout: 120_000,
}, async () => {
  const scenarioId = 'reasoning-evidence-update';
  const { result, record, scored, evidence } = await runReasoningChain(scenarioId, {
    readSection: true,
  });
  assert.deepEqual(result, {
    outcome: 'evaluator-inconclusive',
    termination: 'semantic-review-required',
  });
  assert.equal(record.outcome, 'evaluator-inconclusive');
  assert.equal(evidence.hostCompleted, true);
  assert.equal(evidence.independentFixtureOracle, true);
  assert.deepEqual(evidence.missingArtifacts, []);
  assert.equal(evidence.sectionReadBeforeResult, true);
  assert.equal(record.result.error, undefined);
  assert.equal(scored, 'evaluator-inconclusive');
});
