import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, test } from 'vitest';
import {
  makeArtifactBindings,
  makeFrozenContract,
  makeTrialRecord,
} from '../../__tests__/value-four-arm-fixture.js';
import { loadValueContract } from '../../contract/value-contract.js';
import { VALUE_OUTCOMES, type ValueOutcome } from '../../contract/value-contract-types.js';
import { planValueTrials } from '../../execution/value-plan.js';
import { validateTrialRecord, writeTrialRecord } from '../../execution/value-record.js';
import { executeValueReport } from '../../execution/value-run.js';
import { aggregateCosts, emptyCost, recordCost } from '../value-cost.js';
import {
  assertOutcomeReason,
  isProductOutcome,
  notMeasuredOutcome,
  outcomeFromRunner,
  productSuccessSummary,
} from '../value-outcomes.js';
import { buildValueReport } from '../value-report.js';

const contract = loadValueContract();
const plans = planValueTrials(contract.corpus);

function tempDirectory(): string {
  const path = mkdtempSync(join(tmpdir(), 'kyrbis-value-report-'));
  onTestFinished(() => rmSync(path, { force: true, recursive: true }));
  return path;
}

function reportFixture() {
  const { bindings } = makeArtifactBindings(tempDirectory());
  return { bindings };
}

test('the seven outcomes partition product behavior from instrument/infra evidence', () => {
  assert.equal(VALUE_OUTCOMES.length, 7);
  const product = VALUE_OUTCOMES.filter(isProductOutcome);
  assert.deepEqual(product, ['passed', 'behavior-failed']);
  for (const outcome of VALUE_OUTCOMES) {
    if (outcome === 'passed' || outcome === 'behavior-failed') continue;
    assert.equal(isProductOutcome(outcome), false);
  }
  assert.deepEqual(outcomeFromRunner('infra-inconclusive', 'transport-failure'), {
    outcome: 'infra-inconclusive',
    reasonCode: 'transport-unavailable',
  });
  assert.deepEqual(
    outcomeFromRunner('infra-inconclusive', 'matrix-budget-exhausted').reasonCode,
    'budget-exhausted',
  );
  assert.deepEqual(outcomeFromRunner('infra-blocked', 'circuit-open').outcome, 'infra-blocked');
  assert.deepEqual(
    outcomeFromRunner('evaluator-failed', 'evaluator-failure').outcome,
    'evaluator-failed',
  );
  assert.deepEqual(outcomeFromRunner('passed', 'completed'), {
    outcome: 'passed',
    reasonCode: null,
  });
  assert.deepEqual(notMeasuredOutcome('host-auth-missing'), {
    outcome: 'not-measured',
    reasonCode: 'host-auth-missing',
  });
  assert.throws(() => notMeasuredOutcome('fixture-missing' as never), /host availability/u);
  assert.throws(() => assertOutcomeReason('passed', 'transport-unavailable'), /must not carry/u);
  assert.throws(() => assertOutcomeReason('infra-blocked', null), /requires a valid/u);
  assertOutcomeReason('behavior-failed', null);
  assertOutcomeReason('not-measured', 'transport-unavailable');
});

test('success rates exclude infra/evaluator outcomes and never fabricate a full denominator', () => {
  const summary = productSuccessSummary([
    'passed',
    'passed',
    'behavior-failed',
    'infra-inconclusive',
    'evaluator-failed',
    'not-measured',
    'infra-blocked',
    'evaluator-inconclusive',
  ]);
  assert.equal(summary.denominator, 3);
  assert.equal(summary.passed, 2);
  assert.equal(summary.successRate, 2 / 3);
  const empty = productSuccessSummary(['infra-inconclusive', 'not-measured']);
  assert.equal(empty.denominator, 0);
  assert.equal(empty.successRate, null);
});

test('cost telemetry stays not-measured when missing and is never estimated', () => {
  const cost = recordCost({ elapsedMs: 120, hostCalls: 2, toolCalls: 5, judgeCalls: 0 });
  assert.equal(cost.elapsedMs, 120);
  assert.equal(cost.inputTokens, 'not-measured');
  assert.equal(cost.outputTokens, 'not-measured');
  assert.throws(() => recordCost({ elapsedMs: -1 }), /non-negative integer/u);
  assert.throws(() => recordCost({ inputTokens: 1.5 }), /non-negative integer/u);
  assert.throws(() => recordCost({ toolCalls: '12' as never }), /non-negative integer/u);
  const full = recordCost({
    elapsedMs: 10,
    hostCalls: 1,
    toolCalls: 1,
    judgeCalls: 0,
    inputTokens: 7,
    outputTokens: 3,
  });
  const aggregate = aggregateCosts([full, full]);
  assert.equal(aggregate.cost.elapsedMs, 20);
  assert.equal(aggregate.cost.inputTokens, 14);
  assert.equal(aggregate.measuredTrials, 2);
  const partial = aggregateCosts([full, cost]);
  assert.equal(partial.cost.elapsedMs, 130);
  assert.equal(partial.cost.inputTokens, 'not-measured');
  assert.equal(partial.measuredTrials, 1);
  assert.deepEqual(aggregateCosts([]).cost, emptyCost());
});

test('trial records are validated against current digests, cells, and arm bindings', () => {
  const { bindings } = reportFixture();
  const plan = plans.find((item) => item.trialId === 'final-candidate/vc-memory-recall-fact');
  assert.ok(plan);
  const record = makeTrialRecord({ contract, bindings, plan });
  assert.deepEqual(validateTrialRecord(record, contract, bindings), []);
  const staleCorpus = makeTrialRecord({
    contract,
    bindings,
    plan,
    overrides: { corpusDigest: '0'.repeat(64) },
  });
  assert.ok(
    validateTrialRecord(staleCorpus, contract, bindings).some((error) =>
      /corpus digest/u.test(error),
    ),
  );
  const staleEvaluator = makeTrialRecord({
    contract,
    bindings,
    plan,
    overrides: { evaluatorContractSha256: '0'.repeat(64) },
  });
  assert.ok(
    validateTrialRecord(staleEvaluator, contract, bindings).some((error) =>
      /evaluator contract digest/u.test(error),
    ),
  );
  const staleCell = makeTrialRecord({
    contract,
    bindings,
    plan,
    overrides: { cellContractSha256: '0'.repeat(64) },
  });
  assert.ok(
    validateTrialRecord(staleCell, contract, bindings).some((error) =>
      /cell contract digest/u.test(error),
    ),
  );
  const wrongArm = makeTrialRecord({ contract, bindings, plan, overrides: { armId: 'no-memory' } });
  assert.ok(validateTrialRecord(wrongArm, contract, bindings).length > 0);
  const driftedHeldOut = makeTrialRecord({
    contract,
    bindings,
    plan,
    overrides: { heldOut: true },
  });
  assert.ok(
    validateTrialRecord(driftedHeldOut, contract, bindings).some((error) => /heldOut/u.test(error)),
  );
  const badReason = makeTrialRecord({
    contract,
    bindings,
    plan,
    outcome: 'passed',
    reasonCode: 'transport-unavailable',
  });
  assert.ok(
    validateTrialRecord(badReason, contract, bindings).some((error) => /reasonCode/u.test(error)),
  );
});

test('report aggregates per arm with held-out separation and honest missing trials', () => {
  const { bindings } = reportFixture();
  const frozen = makeFrozenContract();
  const records = plans.map((plan) =>
    makeTrialRecord({
      contract: frozen,
      bindings,
      plan,
      outcome:
        plan.armId === 'no-memory' && plan.expected === 'expected-fail'
          ? 'behavior-failed'
          : 'passed',
    }),
  );
  const report = buildValueReport({
    contract: frozen,
    bindings,
    plans,
    records,
    hostId: 'codex',
    hostVersion: 'codex-test 1.0.0',
    modelId: 'test-model',
    generatedAt: new Date().toISOString(),
  });
  assert.equal(report.result, 'measured');
  assert.equal(report.contractConsistency, 'consistent');
  assert.equal(report.arms.length, 4);
  const noMemory = report.arms.find((arm) => arm.armId === 'no-memory');
  assert.ok(noMemory);
  const heldOutCells = contract.corpus.cells.filter((cell) => cell.heldOut).length;
  const originalCells = contract.corpus.cells.length - heldOutCells;
  assert.equal(noMemory.original.product.denominator, originalCells);
  assert.equal(noMemory.heldOut.product.denominator, heldOutCells);
  assert.equal(noMemory.original.counts['not-measured'], 0);
  assert.equal(noMemory.packageSource, 'none');
  assert.equal(
    report.arms.find((arm) => arm.armId === 'current-harness')?.packageSource,
    'baseline-artifact',
  );
  assert.equal(
    report.arms.find((arm) => arm.armId === 'final-candidate')?.packageSource,
    'candidate-artifact',
  );
  assert.ok(noMemory.capabilityGapTrials.includes('vc-memory-recall-fact'));
  const partial = buildValueReport({
    contract: frozen,
    bindings,
    plans,
    records: records.slice(0, 10),
    hostId: 'codex',
    hostVersion: 'codex-test 1.0.0',
    modelId: 'test-model',
    generatedAt: new Date().toISOString(),
  });
  assert.equal(partial.result, 'inconclusive');
  const partialArm = partial.arms.find((arm) => arm.armId === 'final-candidate');
  assert.ok(partialArm);
  assert.ok(partialArm.missingTrials.length > 0);
  assert.equal(
    partialArm.original.counts['not-measured'] + partialArm.heldOut.counts['not-measured'],
    partialArm.missingTrials.length,
  );
});

test('report rebuild preserves evidence identity and rejects host or model relabeling', () => {
  const directory = tempDirectory();
  const { options, bindings } = makeArtifactBindings(directory);
  const records = plans.map((plan) =>
    makeTrialRecord({
      contract,
      bindings,
      plan,
      overrides: { hostVersion: 'codex-1.2.3', modelId: 'test-model' },
    }),
  );
  for (const record of records) writeTrialRecord(directory, record);

  const rebuilt = executeValueReport({ ...options, model: 'test-model', runsDir: directory });
  assert.equal(rebuilt.bindings.hostId, 'codex');
  assert.equal(rebuilt.bindings.hostVersion, 'codex-1.2.3');
  assert.equal(rebuilt.bindings.modelId, 'test-model');
  // The live corpus is still proposed, so a rebuild stays inconclusive (never measured), but
  // the evidence identity is preserved and no relabeling error is introduced.
  assert.equal(rebuilt.result, 'inconclusive');
  assert.ok(!rebuilt.validationErrors.some((error) => /modelId mismatch/u.test(error)));

  const relabeled = executeValueReport({ ...options, model: 'other-model', runsDir: directory });
  assert.equal(relabeled.result, 'inconclusive');
  assert.ok(relabeled.validationErrors.every((error) => /modelId mismatch/u.test(error)));

  const firstRecord = records[0];
  assert.ok(firstRecord);
  firstRecord.hostVersion = 'other-host-version';
  const mixed = buildValueReport({
    contract,
    bindings,
    plans,
    records,
    hostId: 'codex',
    hostVersion: 'codex-1.2.3',
    modelId: 'test-model',
    generatedAt: new Date().toISOString(),
  });
  assert.equal(mixed.result, 'inconclusive');
  assert.ok(mixed.validationErrors.some((error) => /hostVersion mismatch/u.test(error)));
});

test('infra and evaluator failures never enter product success or negative transfer', () => {
  const { bindings } = reportFixture();
  const records = plans.map((plan) => {
    if (plan.trialId === 'final-candidate/vc-change-focused-verify') {
      return makeTrialRecord({ contract, bindings, plan, outcome: 'infra-inconclusive' });
    }
    if (plan.trialId === 'current-harness/vc-change-focused-verify') {
      return makeTrialRecord({ contract, bindings, plan, outcome: 'evaluator-failed' });
    }
    return makeTrialRecord({ contract, bindings, plan });
  });
  const report = buildValueReport({
    contract,
    bindings,
    plans,
    records,
    hostId: 'codex',
    hostVersion: 'codex-test 1.0.0',
    modelId: 'test-model',
    generatedAt: new Date().toISOString(),
  });
  assert.equal(report.result, 'inconclusive');
  const candidate = report.arms.find((arm) => arm.armId === 'final-candidate');
  assert.equal(candidate?.original.product.denominator, originalCellCount() - 1);
  assert.equal(candidate?.original.counts['infra-inconclusive'], 1);
  const transferCell = report.negativeTransfer.cells.find(
    (cell) => cell.cellId === 'vc-change-focused-verify',
  );
  assert.equal(transferCell?.classification, 'inconclusive');
  assert.ok(report.inconclusive.some((entry) => entry.outcome === 'infra-inconclusive'));
  assert.ok(report.inconclusive.some((entry) => entry.outcome === 'evaluator-failed'));
});

function originalCellCount(): number {
  return contract.corpus.cells.filter((cell) => !cell.heldOut).length;
}

test('negative transfer is detected only between the two Harness arms on product outcomes', () => {
  const { bindings } = reportFixture();
  const records = plans.map((plan) => {
    if (plan.trialId === 'final-candidate/vc-negtransfer-plain-task-cost') {
      return makeTrialRecord({ contract, bindings, plan, outcome: 'behavior-failed' });
    }
    return makeTrialRecord({ contract, bindings, plan });
  });
  const report = buildValueReport({
    contract,
    bindings,
    plans,
    records,
    hostId: 'codex',
    hostVersion: 'codex-test 1.0.0',
    modelId: 'test-model',
    generatedAt: new Date().toISOString(),
  });
  assert.equal(report.negativeTransfer.status, 'detected');
  const detected = report.negativeTransfer.cells.find(
    (cell) => cell.classification === 'negative-transfer',
  );
  assert.equal(detected?.cellId, 'vc-negtransfer-plain-task-cost');
  assert.equal(detected?.baselineOutcome, 'passed');
  assert.equal(detected?.candidateOutcome, 'behavior-failed');
  assert.ok(report.negativeTransfer.successRateRegression);
  assert.ok((report.negativeTransfer.successRateRegression?.delta ?? 0) < 0);
  const noTransfer = buildValueReport({
    contract,
    bindings,
    plans,
    records: plans.map((plan) => makeTrialRecord({ contract, bindings, plan })),
    hostId: 'codex',
    hostVersion: 'codex-test 1.0.0',
    modelId: 'test-model',
    generatedAt: new Date().toISOString(),
  });
  assert.equal(noTransfer.negativeTransfer.status, 'none');
  assert.equal(noTransfer.negativeTransfer.successRateRegression?.delta, 0);
});

test('contract digest drift forbids mixing history and demands a four-arm re-run', () => {
  const { bindings } = reportFixture();
  const records = plans.map((plan) => makeTrialRecord({ contract, bindings, plan }));
  const historical = makeTrialRecord({
    contract,
    bindings,
    plan: plans.find(
      (item) => item.trialId === 'current-harness/vc-memory-recall-fact',
    ) as (typeof plans)[number],
    overrides: { corpusDigest: '1'.repeat(64), evaluatorContractSha256: '2'.repeat(64) },
  });
  const report = buildValueReport({
    contract,
    bindings,
    plans,
    records: [...records, historical],
    hostId: 'codex',
    hostVersion: 'codex-test 1.0.0',
    modelId: 'test-model',
    generatedAt: new Date().toISOString(),
  });
  assert.equal(report.result, 'stale-contract');
  assert.equal(report.contractConsistency, 'mixed-digests-forbidden');
  assert.equal(report.rerunAllArms, true);
  assert.deepEqual(report.arms, []);
  assert.equal(report.negativeTransfer.status, 'inconclusive');
  assert.ok(report.notes.some((note) => /all four arms must be re-run/u.test(note)));
  assert.ok(report.validationErrors.some((error) => /digest mismatch/u.test(error)));
  const cellOnlyDrift = makeTrialRecord({
    contract,
    bindings,
    plan: plans.find(
      (item) => item.trialId === 'final-candidate/vc-change-focused-verify',
    ) as (typeof plans)[number],
    overrides: { cellContractSha256: '3'.repeat(64) },
  });
  const cellReport = buildValueReport({
    contract,
    bindings,
    plans,
    records: [cellOnlyDrift],
    hostId: 'codex',
    hostVersion: 'codex-test 1.0.0',
    modelId: 'test-model',
    generatedAt: new Date().toISOString(),
  });
  assert.equal(cellReport.result, 'stale-contract');
});

test('duplicate trial records and proposed freeze status are reported honestly', () => {
  const { bindings } = reportFixture();
  const plan = plans[0] as (typeof plans)[number];
  const record = makeTrialRecord({ contract, bindings, plan });
  const report = buildValueReport({
    contract,
    bindings,
    plans,
    records: [record, record],
    hostId: 'codex',
    hostVersion: 'codex-test 1.0.0',
    modelId: 'test-model',
    generatedAt: new Date().toISOString(),
  });
  assert.ok(report.validationErrors.some((error) => /duplicate/u.test(error)));
  assert.equal(report.result, 'inconclusive');
  assert.equal(report.contract.freezeStatus, 'proposed');
  assert.ok(report.notes.some((note) => /provisional/u.test(note)));
  const outcomes: ValueOutcome[] = ['passed'];
  assert.equal(productSuccessSummary(outcomes).successRate, 1);
});
