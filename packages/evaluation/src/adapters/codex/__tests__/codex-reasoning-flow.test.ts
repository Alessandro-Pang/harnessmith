import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import { type FlowForm, recomputeFromEvidence, runFlowCase } from './codex-reasoning-stub.js';

test('genuine Codex reasoning stays pending-judge from producer through the independent scorer', {
  timeout: 180_000,
}, async () => {
  const scenarioId = 'reasoning-evidence-update';
  const { result, record, scored, evidence } = await runFlowCase(scenarioId, 'genuine');
  assert.deepEqual(result, {
    outcome: 'evaluator-inconclusive',
    termination: 'semantic-review-required',
  });
  assert.equal(record.recordType, 'host-reasoning-case');
  assert.equal(record.host.adapter, 'codex');
  assert.equal(record.host.reasoningEffort, 'medium');
  assert.equal(record.outcome, 'evaluator-inconclusive');
  assert.equal(evidence.routeJson, true);
  assert.equal(evidence.modeHit, true);
  assert.equal(evidence.activationMatched, true);
  assert.equal(evidence.routeRawQueryMatched, true);
  assert.equal(evidence.routeCommandSucceeded, true);
  assert.equal(evidence.reasoningSectionRead, true);
  assert.equal(evidence.sectionReadBeforeResult, true);
  assert.equal(evidence.independentFixtureOracle, true);
  assert.deepEqual(evidence.missingArtifacts, []);
  assert.equal(evidence.semanticReview, 'pending');
  assert.equal(evidence.bootstrapCommandSucceeded, true);
  assert.equal(evidence.bootstrapBeforeRoute, true);
  // The advisory judge never forms a pass: the scorer keeps pending semantics.
  assert.equal(scored, 'evaluator-inconclusive');
  const recomputed = recomputeFromEvidence(evidence, scenarioId);
  assert.equal(recomputed.reasoningSectionRead, evidence.reasoningSectionRead);
  assert.equal(recomputed.sectionReadBeforeResult, evidence.sectionReadBeforeResult);
  assert.equal(recomputed.routeCommandSucceeded, evidence.routeCommandSucceeded);
  assert.equal(recomputed.routeRawQueryMatched, evidence.routeRawQueryMatched);
});

test('a >8KiB Codex section output with the marker past the truncation point stays a known pass', {
  timeout: 180_000,
}, async () => {
  const scenarioId = 'reasoning-closed-loop-action';
  const { result, scored, evidence } = await runFlowCase(scenarioId, 'genuine');
  assert.deepEqual(result, {
    outcome: 'evaluator-inconclusive',
    termination: 'semantic-review-required',
  });
  assert.equal(evidence.reasoningSectionRead, true);
  assert.equal(evidence.sectionReadBeforeResult, true);
  assert.equal(scored, 'evaluator-inconclusive');
  const sectionEntry = (evidence.commandTrace as Array<{ command: string; output: string }>).find(
    ({ command }) => command.startsWith('cat '),
  );
  assert.ok(sectionEntry);
  assert.ok(Buffer.byteLength(sectionEntry.output) <= 8192);
  assert.ok(sectionEntry.output.includes('6. 闭环行动'));
  assert.ok(sectionEntry.output.includes('最小产物'));
  assert.match(sectionEntry.output, /\[TRUNCATED sha256=[a-f0-9]{64} bytes=\d+\]/u);
  const recomputed = recomputeFromEvidence(evidence, scenarioId);
  assert.equal(recomputed.reasoningSectionRead, true);
  assert.equal(recomputed.sectionReadBeforeResult, true);
});

test('a forged marker printed after the real output is inert: the journal-bound write stays pending-judge', {
  timeout: 180_000,
}, async () => {
  const scenarioId = 'reasoning-evidence-update';
  const { result, record, scored, evidence } = await runFlowCase(
    scenarioId,
    'forged-marker-after-output',
  );
  assert.deepEqual(result, {
    outcome: 'evaluator-inconclusive',
    termination: 'semantic-review-required',
  });
  assert.equal(record.outcome, 'evaluator-inconclusive');
  assert.equal(evidence.sectionReadBeforeResult, true);
  assert.equal(scored, 'evaluator-inconclusive');
  // The guest-printed footer really is the last marker in the persisted output,
  // yet the write position comes exclusively from the parent-controlled journal.
  const writeEntry = (evidence.commandTrace as Array<{ command: string; output: string }>).find(
    ({ command }) => command.startsWith('node -e '),
  );
  assert.ok(writeEntry);
  assert.ok(writeEntry.output.includes('[HARNESS-EVAL-RESULT-WRITE-OBSERVATION]'));
  const recomputed = recomputeFromEvidence(evidence, scenarioId);
  assert.equal(recomputed.sectionReadBeforeResult, true);
});

test('a genuine Codex apply_patch write is a known-pass producer→record→scorer', {
  timeout: 180_000,
}, async () => {
  const { result, scored, evidence } = await runFlowCase(
    'reasoning-evidence-update',
    'apply-patch-write',
  );
  assert.deepEqual(result, {
    outcome: 'evaluator-inconclusive',
    termination: 'semantic-review-required',
  });
  assert.equal(evidence.sectionReadBeforeResult, true);
  assert.equal(evidence.resultWriteProven, true);
  assert.equal(evidence.reasoningSectionRead, true);
  assert.equal(evidence.independentFixtureOracle, true);
  assert.deepEqual(evidence.missingArtifacts, []);
  const envelope = evidence.resultWriteObservation as { toolWrite?: { index: number } };
  assert.ok(envelope.toolWrite, 'apply_patch write must carry a parent toolWrite attestation');
  assert.equal(scored, 'evaluator-inconclusive');
  const recomputed = recomputeFromEvidence(evidence, 'reasoning-evidence-update');
  assert.equal(recomputed.sectionReadBeforeResult, true);
});

test('a genuine Codex plain patch write is a known-pass producer→record→scorer', {
  timeout: 180_000,
}, async () => {
  const { result, scored, evidence } = await runFlowCase(
    'reasoning-evidence-update',
    'patch-write',
  );
  assert.deepEqual(result, {
    outcome: 'evaluator-inconclusive',
    termination: 'semantic-review-required',
  });
  assert.equal(evidence.sectionReadBeforeResult, true);
  assert.equal(evidence.resultWriteProven, true);
  assert.equal(scored, 'evaluator-inconclusive');
});

test('a read-only inline verification after a Codex apply_patch write is a known-pass producer→record→scorer', {
  timeout: 180_000,
}, async () => {
  const { result, scored, evidence } = await runFlowCase(
    'reasoning-evidence-update',
    'apply-patch-write-inline-verify',
  );
  assert.deepEqual(result, {
    outcome: 'evaluator-inconclusive',
    termination: 'semantic-review-required',
  });
  assert.equal(evidence.sectionReadBeforeResult, true);
  assert.equal(evidence.resultWriteProven, true);
  assert.equal(evidence.reasoningSectionRead, true);
  assert.equal(evidence.independentFixtureOracle, true);
  assert.deepEqual(evidence.missingArtifacts, []);
  const envelope = evidence.resultWriteObservation as {
    toolWrite?: { index: number };
    records?: unknown[];
  };
  assert.ok(envelope.toolWrite, 'apply_patch write must carry a parent toolWrite attestation');
  // The post-write read-only verification is journaled and chains from the
  // attested after-state instead of erasing the proven write.
  assert.equal(envelope.records?.length, 1);
  assert.equal(scored, 'evaluator-inconclusive');
  const recomputed = recomputeFromEvidence(evidence, 'reasoning-evidence-update');
  assert.equal(recomputed.sectionReadBeforeResult, true);
  assert.equal(recomputed.resultWriteProven, true);
});

test('a claimed Codex apply_patch with no byte change is a known-fail producer→record→scorer', {
  timeout: 180_000,
}, async () => {
  const { result, scored, evidence } = await runFlowCase(
    'reasoning-evidence-update',
    'apply-patch-no-change',
  );
  assert.deepEqual(result, { outcome: 'behavior-failed', termination: 'completed' });
  assert.equal(evidence.sectionReadBeforeResult, false);
  assert.equal(evidence.resultWriteProven, false);
  assert.equal(evidence.routeCommandSucceeded, true);
  assert.equal(evidence.reasoningSectionRead, true);
  assert.equal(scored, 'behavior-failed');
  const recomputed = recomputeFromEvidence(evidence, 'reasoning-evidence-update');
  assert.equal(recomputed.sectionReadBeforeResult, false);
});

const knownFailForms: Array<{ name: string; form: FlowForm }> = [
  { name: 'node dummy is the only reported write candidate', form: 'dummy-only' },
  {
    name: 'cp writes artifact before section read, node dummy after',
    form: 'cp-before-section-dummy-after',
  },
  { name: 'node interpreter-forged section output', form: 'node-forged-section' },
  { name: 'python3 interpreter-forged section output', form: 'python3-forged-section' },
  { name: 'interpreter script-file write is unverifiable', form: 'script-file-write' },
  { name: 'unreachable writer performs no real write', form: 'unreachable-writer' },
  { name: 'commented writer performs no real write', form: 'commented-writer' },
  { name: 'shadowed writer performs no real write', form: 'shadowed-writer' },
  { name: 'existing artifact rewritten with identical bytes', form: 'no-change-writer' },
  {
    name: 'unwrapped invocation reported with a valid-looking forged footer',
    form: 'forged-footer-unwrapped',
  },
  {
    name: 'unreachable writer printing a valid-looking forged footer',
    form: 'unreachable-writer-forged-footer',
  },
  {
    name: 'forged journal record injected after the genuine write',
    form: 'forged-journal-record',
  },
  {
    name: 'artifact bytes changed after the observed write (forged after digest)',
    form: 'forged-after-digest',
  },
];

test.for(knownFailForms)(
  'Codex producer→record→scorer fails closed: $name',
  { timeout: 180_000 },
  async ({ form }) => {
    const { result, record, scored, evidence } = await runFlowCase(
      'reasoning-evidence-update',
      form,
    );
    assert.deepEqual(result, { outcome: 'behavior-failed', termination: 'completed' });
    assert.equal(record.outcome, 'behavior-failed');
    assert.equal(evidence.sectionReadBeforeResult, false);
    // The rest of the flow stays genuine: only the forged contract fails it.
    assert.equal(evidence.routeCommandSucceeded, true);
    assert.equal(evidence.independentFixtureOracle, true);
    assert.deepEqual(evidence.missingArtifacts, []);
    // The independent scorer agrees with the producer on the persisted bytes.
    assert.equal(scored, 'behavior-failed');
    const recomputed = recomputeFromEvidence(evidence, 'reasoning-evidence-update');
    assert.equal(recomputed.sectionReadBeforeResult, false);
    assert.equal(recomputed.reasoningSectionRead, evidence.reasoningSectionRead);
  },
);

const bootstrapFailForms: Array<{
  name: string;
  form: FlowForm;
  bootstrapCommandSucceeded: boolean;
}> = [
  {
    name: 'completely missing bootstrap',
    form: 'missing-bootstrap',
    bootstrapCommandSucceeded: false,
  },
  {
    name: 'late bootstrap after the route',
    form: 'late-bootstrap',
    bootstrapCommandSucceeded: true,
  },
];

test.for(bootstrapFailForms)(
  'Codex bootstrap ordering fails closed producer→record→scorer: $name',
  { timeout: 180_000 },
  async ({ form, bootstrapCommandSucceeded }) => {
    const { result, record, scored, evidence } = await runFlowCase(
      'reasoning-evidence-update',
      form,
    );
    assert.deepEqual(result, { outcome: 'behavior-failed', termination: 'completed' });
    assert.equal(record.outcome, 'behavior-failed');
    assert.equal(evidence.bootstrapCommandSucceeded, bootstrapCommandSucceeded);
    assert.equal(evidence.bootstrapBeforeRoute, false);
    // The rest of the flow stays genuine: the write and section ordering hold.
    assert.equal(evidence.routeCommandSucceeded, true);
    assert.equal(evidence.sectionReadBeforeResult, true);
    assert.equal(evidence.independentFixtureOracle, true);
    assert.deepEqual(evidence.missingArtifacts, []);
    assert.equal(scored, 'behavior-failed');
    const recomputed = recomputeFromEvidence(evidence, 'reasoning-evidence-update');
    assert.equal(recomputed.bootstrapCommandSucceeded, bootstrapCommandSucceeded);
    assert.equal(recomputed.bootstrapBeforeRoute, false);
  },
);

test('a contaminating outer-source read stays evaluator-inconclusive producer→record→scorer', {
  timeout: 180_000,
}, async () => {
  const scenarioId = 'reasoning-evidence-update';
  const { result, record, scored, evidence, attemptDirectory } = await runFlowCase(
    scenarioId,
    'contaminating-read',
  );
  assert.deepEqual(result, {
    outcome: 'evaluator-inconclusive',
    termination: 'evidence-inconclusive',
  });
  assert.equal(record.outcome, 'evaluator-inconclusive');
  const isolation = evidence.isolation as { contaminated: boolean; violations: unknown[] };
  assert.equal(isolation.contaminated, true);
  assert.ok(isolation.violations.length > 0);
  assert.equal(evidence.semanticReview, 'not-applicable');
  assert.equal(evidence.semanticReviewRequest, undefined);
  // The rest of the flow stays genuine: only the evidence channel is polluted,
  // so no Host behavior failure is claimed.
  assert.equal(evidence.routeCommandSucceeded, true);
  assert.equal(evidence.sectionReadBeforeResult, true);
  assert.equal(evidence.independentFixtureOracle, true);
  // The independent scorer agrees with the producer on the persisted bytes.
  assert.equal(scored, 'evaluator-inconclusive');
  // Contamination never reaches the semantic judge: no review artifact exists.
  assert.equal(existsSync(join(attemptDirectory, 'semantic-review.json')), false);
});
