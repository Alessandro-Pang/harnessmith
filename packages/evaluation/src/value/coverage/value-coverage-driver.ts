/**
 * In-process coverage driver for the value contract layers. Run under c8 via
 * `node --import tsx packages/evaluation/src/value/coverage/value-coverage-driver.ts`; vitest workers do not
 * flush V8 coverage, so the scripts coverage gate exercises these branches through this driver.
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  canonicalJson,
  cellContractSha256,
  loadValueContract,
  sha256Hex,
} from '../contract/value-contract.js';
import { VALUE_OUTCOMES } from '../contract/value-contract-types.js';
import {
  assertRecordArmBinding,
  resolveValueRunBindings,
  valueArmBinding,
} from '../execution/value-arms.js';
import {
  cellRequiredCapabilities,
  findTrialPlan,
  planValueTrials,
} from '../execution/value-plan.js';
import {
  buildTrialRecordBase,
  readTrialRecords,
  trialRecordPath,
  type ValueTrialRecord,
  validateTrialRecord,
  writeTrialRecord,
} from '../execution/value-record.js';
import {
  aggregateCosts,
  assertCostComplete,
  emptyCost,
  recordCost,
} from '../reporting/value-cost.js';
import {
  assertOutcomeReason,
  notMeasuredOutcome,
  outcomeFromRunner,
  productSuccessSummary,
} from '../reporting/value-outcomes.js';
import { buildValueReport } from '../reporting/value-report.js';
import { tarGzipBuffer } from './value-coverage-shared.js';

const contract = loadValueContract();
const plans = planValueTrials(contract.corpus);
const directory = mkdtempSync(join(tmpdir(), 'kyrbis-value-c8-'));

function coverOutcomesAndCost(): void {
  assert.deepEqual(
    outcomeFromRunner('evaluator-inconclusive', 'semantic-review-required').outcome,
    'evaluator-inconclusive',
  );
  assert.deepEqual(outcomeFromRunner('unexpected', 'x').outcome, 'evaluator-failed');
  assert.deepEqual(
    outcomeFromRunner('infra-inconclusive', 'scenario-budget-exhausted').reasonCode,
    'budget-exhausted',
  );
  assert.throws(() => notMeasuredOutcome('budget-exhausted' as never), /host availability/u);
  assert.throws(() => assertOutcomeReason('behavior-failed', 'oracle-missing'), /must not carry/u);
  assert.throws(() => assertOutcomeReason('not-measured', null), /requires a valid/u);
  assertOutcomeReason('evaluator-failed', 'oracle-missing');
  assert.equal(productSuccessSummary([]).successRate, null);
  assert.equal(productSuccessSummary(['passed', 'behavior-failed']).successRate, 0.5);
  assert.equal(recordCost({ elapsedMs: null }).elapsedMs, 'not-measured');
  assert.equal(recordCost({}).hostCalls, 'not-measured');
  assert.throws(() => recordCost({ judgeCalls: -2 }), /non-negative/u);
  assert.throws(() => assertCostComplete({ ...emptyCost(), elapsedMs: 1.2 }), /non-negative/u);
  assertCostComplete(recordCost({ elapsedMs: 1 }));
  assert.equal(aggregateCosts([]).totalTrials, 0);
  const full = recordCost({
    elapsedMs: 1,
    hostCalls: 1,
    toolCalls: 1,
    judgeCalls: 0,
    inputTokens: 1,
    outputTokens: 1,
  });
  assert.equal(aggregateCosts([full, full]).cost.outputTokens, 2);
  assert.equal(aggregateCosts([full, emptyCost()]).cost.outputTokens, 'not-measured');
  assert.equal(canonicalJson(null), 'null');
  assert.equal(sha256Hex('x').length, 64);
}

function coverPlanNegatives(): void {
  const cell = contract.corpus.cells[0];
  assert.ok(cell);
  assert.ok(cellRequiredCapabilities(cell).includes('memoryRead'));
  const profileCell = contract.corpus.cells.find(
    (item) => item.id === 'vc-preference-one-shot-no-profile',
  );
  assert.ok(profileCell && cellRequiredCapabilities(profileCell).includes('profile'));
  const handoffCell = contract.corpus.cells.find(
    (item) => item.id === 'vc-recovery-compaction-continue',
  );
  assert.ok(handoffCell && cellRequiredCapabilities(handoffCell).includes('handoff'));
  const emptyArms = structuredClone(contract.corpus);
  (emptyArms.cells[0] as (typeof emptyArms.cells)[number]).arms = [];
  assert.throws(() => planValueTrials(emptyArms), /no applicable arm/u);
  const unknownArm = structuredClone(contract.corpus);
  const unknownCell = unknownArm.cells[0] as (typeof unknownArm.cells)[number];
  unknownCell.arms = ['ghost' as never];
  unknownCell.expectedByArm = { ghost: 'expected-pass' } as never;
  assert.throws(() => planValueTrials(unknownArm), /unknown arm/u);
  const missingExpectation = structuredClone(contract.corpus);
  delete (missingExpectation.cells[0] as (typeof missingExpectation.cells)[number]).expectedByArm[
    'no-memory'
  ];
  (missingExpectation.cells[0] as (typeof missingExpectation.cells)[number]).arms = [
    'simple-fulltext',
  ];
  assert.throws(() => planValueTrials(missingExpectation), /expectedByArm/u);
  const lowHeldOut = structuredClone(contract.corpus);
  lowHeldOut.heldOutPolicy.minHeldOutCells = 64;
  assert.throws(() => planValueTrials(lowHeldOut), /held-out/u);
  assert.throws(() => findTrialPlan(plans, 'ghost/none'), /Unknown value trial/u);
  assert.ok(findTrialPlan(plans, plans[0]?.trialId ?? ''));
}

function recordFor(armId: (typeof plans)[number]['armId'], cellId: string): ValueTrialRecord {
  const plan = plans.find((item) => item.armId === armId && item.cellId === cellId);
  assert.ok(plan);
  const bindings = resolveValueRunBindings({
    baselineArtifact: join(directory, 'baseline.tgz'),
    baselineSha256: sha256Hex(tarGzipBuffer('baseline')),
    candidateArtifact: join(directory, 'candidate.tgz'),
    candidateSha256: sha256Hex(tarGzipBuffer('candidate')),
  });
  const timestamp = new Date().toISOString();
  const cell = contract.corpus.cells.find((item) => item.id === cellId);
  const checks = (cell?.oracle.deterministic?.checks ?? []).map((check) => ({
    id: check.id,
    kind: check.kind,
    passed: true,
  }));
  return {
    ...buildTrialRecordBase({
      plan,
      contract,
      bindings,
      armBinding: valueArmBinding(armId, bindings),
      hostId: 'codex',
      hostVersion: 'v',
      modelId: 'm',
      modelVersion: 'not-measured',
    }),
    evaluatedAt: timestamp,
    startedAt: timestamp,
    finishedAt: timestamp,
    outcome: 'passed',
    reasonCode: null,
    termination: 'completed',
    attempts: 1,
    transportFailures: 0,
    cost: emptyCost(),
    checks,
    judge: null,
    evidence: {
      finalResponseSha256: sha256Hex(`${armId}/${cellId} final`),
      transcriptSha256: sha256Hex(`${armId}/${cellId} transcript`),
    },
  };
}

function coverRecordValidation(): void {
  writeFileSync(join(directory, 'baseline.tgz'), tarGzipBuffer('baseline'));
  writeFileSync(join(directory, 'candidate.tgz'), tarGzipBuffer('candidate'));
  const bindings = resolveValueRunBindings({
    baselineArtifact: join(directory, 'baseline.tgz'),
    baselineSha256: sha256Hex(tarGzipBuffer('baseline')),
    candidateArtifact: join(directory, 'candidate.tgz'),
    candidateSha256: sha256Hex(tarGzipBuffer('candidate')),
  });
  const record = recordFor('final-candidate', 'vc-memory-recall-fact');
  assert.deepEqual(validateTrialRecord(record, contract, bindings), []);
  const broken: ValueTrialRecord[] = [
    { ...record, schemaVersion: 2 as never },
    { ...record, cellId: 'vc-ghost' },
    { ...record, armId: 'no-memory' },
    { ...record, heldOut: true },
    { ...record, expected: 'expected-fail' },
    { ...record, corpusDigest: 'z'.repeat(64) },
    { ...record, evaluatedAt: 'yesterday' },
    { ...record, outcome: 'ghost' as never },
    { ...record, outcome: 'infra-blocked', reasonCode: null },
    { ...record, cost: { ...emptyCost(), toolCalls: -1 } },
    { ...record, installedPackageSha256: null },
  ];
  for (const item of broken) assert.ok(validateTrialRecord(item, contract, bindings).length > 0);
  assert.throws(
    () => assertRecordArmBinding({ ...record, candidateBinding: 'baseline-artifact' }, bindings),
    /candidateBinding/u,
  );
  const outDir = join(directory, 'records');
  mkdirSync(outDir);
  assert.deepEqual(readTrialRecords(outDir), []);
  writeTrialRecord(outDir, record);
  assert.equal(readTrialRecords(outDir).length, 1);
  assert.throws(() => writeTrialRecord(outDir, record), /EEXIST/u);
  assert.ok(trialRecordPath(outDir, 'no-memory', 'vc-x').includes('trials'));
  const report = buildValueReport({
    contract,
    bindings,
    plans,
    records: [record, record],
    hostId: 'codex',
    hostVersion: 'v',
    modelId: 'm',
    generatedAt: new Date().toISOString(),
  });
  assert.ok(report.validationErrors.some((error) => /duplicate/u.test(error)));
  assert.equal(report.result, 'inconclusive');
}

try {
  coverOutcomesAndCost();
  coverPlanNegatives();
  coverRecordValidation();
  assert.equal(VALUE_OUTCOMES.length, 7);
  assert.equal(
    cellContractSha256(contract.corpus.cells[0] as (typeof contract.corpus.cells)[number]).length,
    64,
  );
  process.stdout.write('value-coverage-driver: ok\n');
} finally {
  rmSync(directory, { recursive: true, force: true });
}
