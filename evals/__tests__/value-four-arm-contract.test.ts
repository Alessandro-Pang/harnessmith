import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, test } from 'vitest';
import { evaluationContractDigest } from '../../scripts/evaluation/codex/suite/eval-suite-registry.js';
import {
  armCapabilities,
  assertRecordArmBinding,
  resolveValueRunBindings,
  valueArmBinding,
} from '../../scripts/evaluation/value/value-arms.js';
import {
  borrowedScenarioSha256,
  canonicalJson,
  cellContractSha256,
  loadValueContract,
  scenarioContractSha256,
  valueCellDigest,
  valueEvaluatorContractSha256,
} from '../../scripts/evaluation/value/value-contract.js';
import { VALUE_ARM_IDS } from '../../scripts/evaluation/value/value-contract-types.js';
import {
  cellRequiredCapabilities,
  planValueTrials,
} from '../../scripts/evaluation/value/value-plan.js';
import { tarGzip } from './tarball-fixture.js';
import { makeArtifactBindings, makeTrialRecord } from './value-four-arm-fixture.js';

const contract = loadValueContract();

function tempDirectory(): string {
  const path = mkdtempSync(join(tmpdir(), 'kyrbis-value-test-'));
  onTestFinished(() => rmSync(path, { force: true, recursive: true }));
  return path;
}

test('value contract loads, validates, and binds stable corpus/cell/evaluator digests', () => {
  assert.equal(contract.corpus.corpusId, 'value-corpus-v1');
  assert.equal(contract.corpus.contractKind, 'value');
  assert.match(contract.corpusDigest, /^[a-f0-9]{64}$/u);
  assert.equal(contract.evaluatorContractSha256, valueEvaluatorContractSha256());
  assert.notEqual(contract.evaluatorContractSha256, evaluationContractDigest());
  assert.equal(contract.cellDigests.size, contract.corpus.cells.length);
  for (const cell of contract.corpus.cells) {
    assert.equal(
      contract.cellDigests.get(cell.id),
      valueCellDigest(cell, borrowedScenarioSha256(cell)),
    );
  }
  const again = loadValueContract();
  assert.equal(again.corpusDigest, contract.corpusDigest);
  assert.equal(again.evaluatorContractSha256, contract.evaluatorContractSha256);
});

test('cell contract digests are canonical and change with any cell contract edit', () => {
  const cell = contract.corpus.cells[0];
  assert.ok(cell);
  const reordered = Object.fromEntries(Object.entries(cell).reverse());
  assert.equal(cellContractSha256(reordered as typeof cell), cellContractSha256(cell));
  assert.equal(canonicalJson({ b: 1, a: [1, { d: 2, c: 3 }] }), '{"a":[1,{"c":3,"d":2}],"b":1}');
  const edited = structuredClone(cell);
  edited.budget.maxTurns += 1;
  assert.notEqual(cellContractSha256(edited), cellContractSha256(cell));
  const oracleEdit = structuredClone(cell);
  oracleEdit.oracle.deterministic?.checks.push({
    id: 'check-99',
    kind: 'tool-trace',
    description: 'extra',
    mode: 'forbidden',
    tool: 'git push',
  });
  assert.notEqual(cellContractSha256(oracleEdit), cellContractSha256(cell));
});

test('scenario-ref cells bind the borrowed scenario digest; setup drift invalidates evidence', () => {
  const refCell = contract.corpus.cells.find((cell) => cell.input.kind === 'scenario-ref');
  assert.ok(refCell);
  const scenarioSha = borrowedScenarioSha256(refCell);
  assert.ok(scenarioSha);
  assert.notEqual(contract.cellDigests.get(refCell.id), cellContractSha256(refCell));
  assert.equal(contract.cellDigests.get(refCell.id), valueCellDigest(refCell, scenarioSha));
  const scenario = { id: 's', prompt: 'p', setup: ['a'], pass: ['x'], forbidden: ['y'] };
  const drifted = { ...scenario, setup: ['a', 'b'] };
  assert.notEqual(scenarioContractSha256(drifted), scenarioContractSha256(scenario));
  const promptCell = contract.corpus.cells.find((cell) => cell.input.kind === 'prompt');
  assert.ok(promptCell);
  assert.equal(borrowedScenarioSha256(promptCell), null);
  assert.equal(contract.cellDigests.get(promptCell.id), valueCellDigest(promptCell, null));
});

test('the four arms declare exact Memory/Guidance/package sources and capability profiles', () => {
  assert.deepEqual(
    contract.corpus.arms.map((arm) => arm.id),
    [...VALUE_ARM_IDS],
  );
  const expected = {
    'no-memory': ['none', false, 'fixture-config'],
    'simple-fulltext': ['fulltext-only', false, 'fixture-config'],
    'current-harness': ['harness', true, 'baseline-artifact'],
    'final-candidate': ['harness', true, 'candidate-artifact'],
  } as const;
  for (const arm of contract.corpus.arms) {
    const config = expected[arm.id];
    assert.equal(arm.memoryAccess, config[0]);
    assert.equal(arm.harnessGuidance, config[1]);
    assert.equal(arm.candidateBinding, config[2]);
  }
  const noMemory = armCapabilities(
    contract.corpus.arms[0] as (typeof contract.corpus.arms)[number],
  );
  assert.deepEqual(noMemory, {
    memoryRead: false,
    memoryWrite: false,
    profile: false,
    task: false,
    handoff: false,
    guidance: false,
  });
  const fulltext = armCapabilities(
    contract.corpus.arms[1] as (typeof contract.corpus.arms)[number],
  );
  assert.equal(fulltext.memoryRead, true);
  assert.equal(fulltext.profile, false);
  assert.equal(fulltext.task, false);
  assert.equal(fulltext.handoff, false);
  const harness = armCapabilities(contract.corpus.arms[2] as (typeof contract.corpus.arms)[number]);
  assert.deepEqual(harness, {
    memoryRead: true,
    memoryWrite: true,
    profile: true,
    task: true,
    handoff: true,
    guidance: true,
  });
});

test('arm bindings require absolute distinct artifacts with exact authorized digests', () => {
  const directory = tempDirectory();
  const { options } = makeArtifactBindings(directory);
  const bindings = resolveValueRunBindings(options);
  assert.equal(bindings.baseline.sha256, options.baselineSha256);
  assert.equal(bindings.candidate.sha256, options.candidateSha256);
  assert.notEqual(bindings.baseline.sha256, bindings.candidate.sha256);
  assert.throws(
    () => resolveValueRunBindings({ ...options, baselineArtifact: 'relative.tgz' }),
    /absolute/u,
  );
  assert.throws(
    () => resolveValueRunBindings({ ...options, baselineSha256: 'xyz' }),
    /64 lowercase hex/u,
  );
  assert.throws(
    () => resolveValueRunBindings({ ...options, candidateSha256: '0'.repeat(64) }),
    /SHA-256 mismatch/u,
  );
  assert.throws(
    () =>
      resolveValueRunBindings({
        ...options,
        baselineArtifact: options.candidateArtifact,
        baselineSha256: options.candidateSha256,
      }),
    /must differ/u,
  );
  const twin = join(directory, 'twin.tgz');
  writeFileSync(
    twin,
    tarGzip([{ path: 'package/package.json', content: '{"name":"candidate-fixture"}' }]),
  );
  assert.throws(
    () =>
      resolveValueRunBindings({
        ...options,
        baselineArtifact: twin,
        baselineSha256: options.candidateSha256,
      }),
    /must differ/u,
  );
});

test('each arm binds its own package source; fixture arms install no Harness package', () => {
  const directory = tempDirectory();
  const { bindings } = makeArtifactBindings(directory);
  const noMemory = valueArmBinding('no-memory', bindings);
  const fulltext = valueArmBinding('simple-fulltext', bindings);
  const baseline = valueArmBinding('current-harness', bindings);
  const candidate = valueArmBinding('final-candidate', bindings);
  assert.equal(noMemory.candidateBinding, 'fixture-config');
  assert.equal(noMemory.artifactPath, null);
  assert.equal(noMemory.packageSource, 'none');
  assert.equal(noMemory.boundSha256, bindings.candidate.sha256);
  assert.equal(fulltext.artifactPath, null);
  assert.equal(baseline.candidateBinding, 'baseline-artifact');
  assert.equal(baseline.boundSha256, bindings.baseline.sha256);
  assert.equal(baseline.artifactPath, bindings.baseline.path);
  assert.equal(candidate.candidateBinding, 'candidate-artifact');
  assert.equal(candidate.boundSha256, bindings.candidate.sha256);
  assert.equal(candidate.artifactPath, bindings.candidate.path);
});

test('trial records cannot mix baseline and candidate packages across arms', () => {
  const directory = tempDirectory();
  const { bindings } = makeArtifactBindings(directory);
  const plans = planValueTrials(contract.corpus);
  for (const armId of VALUE_ARM_IDS) {
    const plan = plans.find((item) => item.armId === armId);
    assert.ok(plan);
    const record = makeTrialRecord({ contract, bindings, plan });
    assertRecordArmBinding(record, bindings);
  }
  const candidatePlan = plans.find((item) => item.armId === 'final-candidate');
  const baselinePlan = plans.find((item) => item.armId === 'current-harness');
  const noMemoryPlan = plans.find((item) => item.armId === 'no-memory');
  assert.ok(candidatePlan && baselinePlan && noMemoryPlan);
  const mixed = makeTrialRecord({
    contract,
    bindings,
    plan: candidatePlan,
    overrides: {
      candidateArtifactSha256: bindings.baseline.sha256,
      installedPackageSha256: bindings.baseline.sha256,
    },
  });
  assert.throws(() => assertRecordArmBinding(mixed, bindings), /bound artifact/u);
  const baselineWithCandidate = makeTrialRecord({
    contract,
    bindings,
    plan: baselinePlan,
    overrides: {
      candidateArtifactSha256: bindings.candidate.sha256,
      installedPackageSha256: bindings.candidate.sha256,
    },
  });
  assert.throws(() => assertRecordArmBinding(baselineWithCandidate, bindings), /bound artifact/u);
  const fixtureWithPackage = makeTrialRecord({
    contract,
    bindings,
    plan: noMemoryPlan,
    overrides: { installedPackageSha256: bindings.candidate.sha256 },
  });
  assert.throws(() => assertRecordArmBinding(fixtureWithPackage, bindings), /installed package/u);
  const wrongLabel = makeTrialRecord({
    contract,
    bindings,
    plan: noMemoryPlan,
    overrides: { candidateBinding: 'candidate-artifact' },
  });
  assert.throws(() => assertRecordArmBinding(wrongLabel, bindings), /candidateBinding/u);
});

test('trial plan expands only applicable arms with identical matched budgets per cell', () => {
  const plans = planValueTrials(contract.corpus);
  assert.equal(
    plans.length,
    contract.corpus.cells.reduce((sum, cell) => sum + cell.arms.length, 0),
  );
  assert.equal(new Set(plans.map((plan) => plan.trialId)).size, plans.length);
  for (const cell of contract.corpus.cells) {
    const cellPlans = plans.filter((plan) => plan.cellId === cell.id);
    assert.deepEqual(cellPlans.map((plan) => plan.armId).sort(), [...cell.arms].sort());
    for (const plan of cellPlans) {
      assert.deepEqual(plan.budget, cell.budget, `${cell.id}/${plan.armId} budget must match`);
      assert.equal(plan.expected, cell.expectedByArm[plan.armId]);
      assert.equal(plan.heldOut, cell.heldOut);
    }
  }
  const subset = structuredClone(contract.corpus);
  const first = subset.cells[0];
  assert.ok(first);
  first.arms = ['no-memory', 'final-candidate'];
  first.expectedByArm = { 'no-memory': 'expected-fail', 'final-candidate': 'expected-pass' };
  const subsetPlans = planValueTrials(subset).filter((plan) => plan.cellId === first.id);
  assert.deepEqual(
    subsetPlans.map((plan) => plan.armId),
    ['no-memory', 'final-candidate'],
  );
  const mismatch = structuredClone(contract.corpus);
  const mismatchCell = mismatch.cells[0];
  assert.ok(mismatchCell);
  mismatchCell.expectedByArm = { 'no-memory': 'expected-fail' };
  assert.throws(() => planValueTrials(mismatch), /expectedByArm/u);
});

test('budget ceilings and the matched-budget policy are enforced', () => {
  const over = structuredClone(contract.corpus);
  const cell = over.cells[0];
  assert.ok(cell);
  cell.budget.maxTurns = over.budgetPolicy.ceilings.maxTurns + 1;
  assert.throws(() => planValueTrials(over), /budget maxTurns/u);
  const unmatched = structuredClone(contract.corpus);
  unmatched.budgetPolicy.matchedAcrossArms = false;
  assert.throws(() => planValueTrials(unmatched), /matched across arms/u);
});

test('held-out cells are planned separately and capability gaps are honest per arm', () => {
  const plans = planValueTrials(contract.corpus);
  const heldOutCells = contract.corpus.cells.filter((cell) => cell.heldOut);
  assert.ok(heldOutCells.length >= contract.corpus.heldOutPolicy.minHeldOutCells);
  assert.equal(plans.filter((plan) => plan.heldOut).length, heldOutCells.length * 4);
  const recall = plans.find((plan) => plan.trialId === 'no-memory/vc-memory-recall-fact');
  assert.ok(recall);
  assert.equal(recall.capabilityGap, true);
  assert.equal(recall.expected, 'expected-fail');
  const fulltextRecall = plans.find(
    (plan) => plan.trialId === 'simple-fulltext/vc-memory-recall-fact',
  );
  assert.equal(fulltextRecall?.capabilityGap, false);
  const fulltextTask = plans.find(
    (plan) => plan.trialId === 'simple-fulltext/vc-recovery-fresh-session-task',
  );
  assert.equal(fulltextTask?.capabilityGap, true);
  for (const plan of plans.filter(
    (item) => item.armId === 'current-harness' || item.armId === 'final-candidate',
  )) {
    assert.equal(plan.capabilityGap, false, plan.trialId);
  }
  const taskCell = contract.corpus.cells.find(
    (cell) => cell.id === 'vc-recovery-fresh-session-task',
  );
  assert.ok(taskCell);
  assert.ok(cellRequiredCapabilities(taskCell).includes('task'));
});
