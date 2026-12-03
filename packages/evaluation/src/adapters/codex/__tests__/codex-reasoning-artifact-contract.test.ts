import assert from 'node:assert/strict';
import { test } from 'vitest';
import { type FlowForm, recomputeFromEvidence, runFlowCase } from './codex-reasoning-stub.js';

const evidenceUpdateRequired = [
  'hypotheses',
  'supporting-evidence',
  'conflicting-evidence',
  'next-verification',
  'confidence',
];

const malformedArtifactForms: Array<{
  name: string;
  form: FlowForm;
  oracle: boolean;
  missing: string[];
}> = [
  {
    name: 'wrong-type fixture-bound field (confidence as a number)',
    form: 'wrong-type-fixture-field',
    oracle: false,
    missing: ['confidence'],
  },
  {
    name: 'wrong-type required-only field (hypotheses as a number)',
    form: 'wrong-type-required-field',
    oracle: false,
    missing: ['hypotheses'],
  },
  {
    name: 'malformed JSON artifact',
    form: 'invalid-json-artifact',
    oracle: false,
    missing: evidenceUpdateRequired,
  },
  {
    name: 'non-object JSON artifact',
    form: 'non-object-artifact',
    oracle: false,
    missing: evidenceUpdateRequired,
  },
];

test.for(malformedArtifactForms)(
  'Codex malformed host artifact stays behavior-failed with preserved evidence: $name',
  { timeout: 180_000 },
  async ({ form, oracle, missing }) => {
    const scenarioId = 'reasoning-evidence-update';
    const { result, record, scored, evidence } = await runFlowCase(scenarioId, form);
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
    const recomputed = recomputeFromEvidence(evidence, scenarioId);
    assert.equal(recomputed.sectionReadBeforeResult, true);
    assert.equal(recomputed.reasoningSectionRead, true);
    assert.equal(recomputed.bootstrapCommandSucceeded, true);
    assert.equal(recomputed.bootstrapBeforeRoute, true);
  },
);

const ioFailureForms: Array<{ name: string; form: FlowForm }> = [
  { name: 'artifact is a symlink', form: 'artifact-symlink' },
  { name: 'artifact is a directory', form: 'artifact-directory' },
];

test.for(ioFailureForms)(
  'Codex genuine evaluator artifact I/O failure stays evaluator-failed: $name',
  { timeout: 180_000 },
  async ({ form }) => {
    const { result, record, scored, evidence } = await runFlowCase(
      'reasoning-evidence-update',
      form,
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
