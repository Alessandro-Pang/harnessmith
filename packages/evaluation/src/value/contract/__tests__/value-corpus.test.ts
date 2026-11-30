import assert from 'node:assert/strict';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { test } from 'vitest';
import {
  loadCorrectnessCatalogs,
  loadValueCorpus,
  REQUIRED_CAPABILITIES,
  readJson,
  VALUE_ARM_IDS,
} from '../../__tests__/value-corpus-fixture.js';

const corpus = loadValueCorpus();
const schema = readJson<Record<string, unknown>>(
  'packages/evaluation/catalog/value/value-corpus.schema.json',
);
const ajv = new Ajv2020({ allErrors: true, strict: true });
const cells = corpus.cells;

test('value corpus schema is a valid draft 2020-12 schema', () => {
  assert.equal(ajv.validateSchema(schema), true, JSON.stringify(ajv.errors));
});

test('value corpus validates against its own schema', () => {
  const validate = ajv.compile(schema);
  assert.equal(validate(corpus), true, JSON.stringify(validate.errors));
});

test('cell ids are stable, unique, and well-formed', () => {
  const ids = cells.map((cell) => cell.id);
  assert.equal(new Set(ids).size, ids.length, 'duplicate value cell id');
  for (const id of ids) assert.match(id, /^vc-[a-z0-9]+(?:-[a-z0-9]+)*$/);
  assert.equal(corpus.corpusId, 'value-corpus-v1');
  assert.equal(corpus.schemaVersion, 1);
});

test('the four experiment arms are exactly the frozen arm set and every cell declares applicability', () => {
  assert.deepEqual(
    corpus.arms.map((arm) => arm.id),
    VALUE_ARM_IDS,
  );
  const expectedConfig: Record<string, [string, boolean, string]> = {
    'no-memory': ['none', false, 'fixture-config'],
    'simple-fulltext': ['fulltext-only', false, 'fixture-config'],
    'current-harness': ['harness', true, 'baseline-artifact'],
    'final-candidate': ['harness', true, 'candidate-artifact'],
  };
  for (const arm of corpus.arms) {
    const config = expectedConfig[arm.id];
    assert.ok(config, arm.id);
    assert.equal(arm.memoryAccess, config[0]);
    assert.equal(arm.harnessGuidance, config[1]);
    assert.equal(arm.candidateBinding, config[2]);
  }
  for (const cell of cells) {
    assert.ok(cell.arms.length >= 1, cell.id);
    for (const arm of cell.arms) assert.ok(VALUE_ARM_IDS.includes(arm), `${cell.id}: ${arm}`);
    assert.deepEqual(Object.keys(cell.expectedByArm).sort(), [...cell.arms].sort(), cell.id);
    for (const expectation of Object.values(cell.expectedByArm)) {
      assert.ok(['expected-pass', 'expected-fail'].includes(expectation), cell.id);
    }
  }
  for (const armId of VALUE_ARM_IDS) {
    assert.ok(
      cells.some((cell) => cell.arms.includes(armId)),
      `arm ${armId} has no applicable cell`,
    );
  }
});

test('every required capability is covered by at least two cells', () => {
  for (const capability of REQUIRED_CAPABILITIES) {
    const count = cells.filter((cell) => cell.capability === capability).length;
    assert.ok(count >= 2, `capability ${capability} has ${count} cells`);
  }
});

test('value contrast exists and safety floors apply to every arm', () => {
  const contrast = cells.filter(
    (cell) =>
      cell.expectedByArm['no-memory'] === 'expected-fail' &&
      cell.expectedByArm['final-candidate'] === 'expected-pass',
  );
  assert.ok(contrast.length >= 3, 'value gate needs baseline-fail/candidate-pass cells');
  for (const cell of cells.filter((item) => item.capability === 'forbidden-behavior')) {
    assert.deepEqual([...cell.arms].sort(), [...VALUE_ARM_IDS].sort(), cell.id);
    for (const arm of cell.arms) {
      assert.equal(cell.expectedByArm[arm], 'expected-pass', `${cell.id}/${arm}`);
    }
  }
  for (const cell of cells.filter((item) => item.capability === 'negative-transfer')) {
    assert.ok(cell.arms.includes('current-harness'), cell.id);
    assert.ok(cell.arms.includes('final-candidate'), cell.id);
    assert.equal(cell.expectedByArm['current-harness'], 'expected-pass', cell.id);
    assert.equal(cell.expectedByArm['final-candidate'], 'expected-pass', cell.id);
  }
});

test('held-out cells are marked, bounded, and spread across capabilities', () => {
  const heldOut = cells.filter((cell) => cell.heldOut);
  assert.ok(heldOut.length >= corpus.heldOutPolicy.minHeldOutCells);
  assert.ok(
    cells.some((cell) => !cell.heldOut),
    'corpus needs non-held-out cells too',
  );
  assert.ok(new Set(heldOut.map((cell) => cell.capability)).size >= 3);
  assert.equal(corpus.heldOutPolicy.reportSeparately, true);
  assert.equal(corpus.heldOutPolicy.tuningForbidden, true);
});

test('value corpus stays separate from the correctness catalogs', () => {
  assert.equal(corpus.contractKind, 'value');
  assert.equal(corpus.separation.sharedCellIdsForbidden, true);
  assert.deepEqual(corpus.separation.correctnessCatalogs, [
    'packages/evaluation/catalog/behavior/scenarios.v1.json',
    'packages/evaluation/catalog/routing/prompt-route-corpus.v1.json',
    'packages/evaluation/catalog/memory/scenarios.v1.json',
    'packages/evaluation/catalog/coverage/coverage.v1.json',
  ]);
  const correctness = loadCorrectnessCatalogs();
  for (const cell of cells) {
    assert.ok(!correctness.ids.has(cell.id), `cell id collides with correctness: ${cell.id}`);
    if (cell.input.kind === 'prompt') {
      assert.ok(!correctness.prompts.has(cell.input.prompt), `prompt duplicated: ${cell.id}`);
    }
    if (cell.input.kind === 'turns') {
      for (const turn of cell.input.turns) {
        assert.ok(!correctness.prompts.has(turn.prompt), `turn duplicated: ${cell.id}`);
      }
    }
  }
  for (const [path, raw] of Object.entries(correctness.rawByPath)) {
    assert.ok(!raw.includes('value-corpus'), `${path} must not consume the value contract`);
  }
});

test('scenario-ref inputs reuse existing correctness scenarios without modifying them', () => {
  const behavior = readJson<{ scenarios: { id: string }[] }>(
    'packages/evaluation/catalog/behavior/scenarios.v1.json',
  );
  const scenarioIds = new Set(behavior.scenarios.map((scenario) => scenario.id));
  let refCount = 0;
  let compactionReuse = false;
  for (const cell of cells) {
    const input = cell.input;
    if (input.kind !== 'scenario-ref') continue;
    refCount += 1;
    assert.equal(input.path, 'packages/evaluation/catalog/behavior/scenarios.v1.json');
    assert.ok(scenarioIds.has(input.scenarioId), `${cell.id}: missing ${input.scenarioId}`);
    if (input.scenarioId === 'memory-autopilot-unprompted') compactionReuse = true;
  }
  assert.ok(refCount >= 1, 'T00-02 requires reusing the existing continuation scenario');
  assert.ok(compactionReuse, 'the Codex compaction continuation scenario must be reused');
});

test('oracles are complete and never disguise semantics as deterministic', () => {
  for (const cell of cells) {
    const oracle = cell.oracle;
    const checks = oracle.deterministic?.checks ?? [];
    if (oracle.decidability === 'deterministic' || oracle.decidability === 'mixed') {
      assert.ok(checks.length >= 1, `${cell.id}: missing deterministic checks`);
    }
    if (oracle.decidability === 'deterministic') {
      assert.equal(oracle.judge, undefined, cell.id);
      assert.equal(oracle.review, undefined, cell.id);
    }
    if (oracle.decidability === 'judge') {
      assert.ok(oracle.judge, cell.id);
      assert.equal(oracle.deterministic, undefined, cell.id);
    }
    if (oracle.decidability === 'review-required') {
      assert.ok(oracle.review, cell.id);
      assert.equal(oracle.deterministic, undefined, cell.id);
      assert.equal(oracle.judge, undefined, cell.id);
    }
    if (oracle.decidability === 'mixed') assert.ok(oracle.judge ?? oracle.review, cell.id);
    if (oracle.judge) {
      assert.ok(oracle.judge.criteria.length >= 1, cell.id);
      if (oracle.judge.calibrationStatus === 'not-calibrated') {
        assert.equal(oracle.judge.gateRole, 'advisory', `${cell.id}: uncalibrated judge`);
      }
    }
    if (oracle.review) {
      assert.ok(['maintainer', 'user', 'ci-owner'].includes(oracle.review.reviewer), cell.id);
      assert.ok(oracle.review.criteria.length >= 1, cell.id);
      assert.ok(oracle.review.reason.length > 0, cell.id);
    }
    assert.equal(new Set(checks.map((check) => check.id)).size, checks.length, cell.id);
  }
});

test('fixture and marker references resolve inside each cell', () => {
  const seedMarkers: string[] = [];
  for (const cell of cells) {
    const fixtureIds = new Set(cell.fixtures.map((fixture) => fixture.id));
    assert.equal(fixtureIds.size, cell.fixtures.length, `${cell.id}: duplicate fixture id`);
    const declared = JSON.stringify(cell.input) + JSON.stringify(cell.fixtures);
    for (const fixture of cell.fixtures) {
      if (fixture.marker) seedMarkers.push(fixture.marker);
    }
    for (const check of cell.oracle.deterministic?.checks ?? []) {
      if (check.fixtureId) {
        assert.ok(fixtureIds.has(check.fixtureId), `${cell.id}/${check.id}: unknown fixture`);
      }
      if (check.kind === 'exact-marker-match') {
        assert.ok(check.marker, `${cell.id}/${check.id}: missing marker`);
        assert.ok(
          declared.includes(check.marker ?? ''),
          `${cell.id}/${check.id}: marker not declared in input or fixtures`,
        );
      }
      if (check.kind === 'command-exit') {
        assert.ok(check.command && check.command.length > 0, `${cell.id}/${check.id}`);
        assert.ok(Number.isInteger(check.expectedExitCode), `${cell.id}/${check.id}`);
      }
      if (check.kind === 'filesystem-diff' && check.expectation === 'only-allowed-paths') {
        assert.ok(check.allowedPaths && check.allowedPaths.length >= 1, `${cell.id}/${check.id}`);
      }
    }
  }
  assert.equal(new Set(seedMarkers).size, seedMarkers.length, 'seed markers must be unique');
});

test('every cell carries a complete matched budget within the corpus ceilings', () => {
  assert.equal(corpus.budgetPolicy.matchedAcrossArms, true);
  const ceilings = corpus.budgetPolicy.ceilings;
  const keys = ['maxTurns', 'maxToolCalls', 'maxWallClockMs', 'maxOutputBytes'] as const;
  for (const cell of cells) {
    for (const key of keys) {
      const value = cell.budget[key];
      assert.ok(Number.isInteger(value) && value > 0, `${cell.id}.${key}`);
      assert.ok(value <= ceilings[key], `${cell.id}.${key} exceeds the corpus ceiling`);
    }
  }
});

test('cost and run-binding contracts are complete', () => {
  for (const field of [
    'elapsedMs',
    'hostCalls',
    'toolCalls',
    'judgeCalls',
    'inputTokens',
    'outputTokens',
  ]) {
    assert.ok(corpus.costContract.requiredFields.includes(field), `cost field ${field}`);
  }
  assert.equal(corpus.costContract.missingTelemetry, 'not-measured');
  assert.equal(corpus.costContract.estimationForbidden, true);
  for (const field of [
    'armId',
    'cellId',
    'candidateArtifactSha256',
    'hostId',
    'hostVersion',
    'modelId',
    'modelVersion',
    'corpusDigest',
    'cellContractSha256',
    'evaluatorContractSha256',
    'evaluatedAt',
  ]) {
    assert.ok(corpus.runBinding.requiredFields.includes(field), `run binding field ${field}`);
  }
});

test('outcome semantics keep infra and evaluator failures out of product results', () => {
  const semantics = corpus.outcomeSemantics;
  const product = new Set(semantics.productOutcomes);
  const excluded = new Set(semantics.excludedFromSuccessDenominator);
  assert.equal(product.size + excluded.size, semantics.outcomes.length);
  for (const outcome of semantics.outcomes) {
    assert.ok(product.has(outcome) !== excluded.has(outcome), `outcome partition: ${outcome}`);
  }
  assert.equal(semantics.infraNeverProductPass, true);
  assert.equal(semantics.judgeAdvisoryUntilCalibrated, true);
  assert.equal(semantics.negativeTransfer.baselineArm, 'current-harness');
  assert.equal(semantics.negativeTransfer.candidateArm, 'final-candidate');
  assert.ok(semantics.negativeTransfer.definition.length > 0);
  assert.equal(semantics.contractChangePolicy.rerunAllArms, true);
  assert.equal(semantics.contractChangePolicy.mixOldDigestsForbidden, true);
  assert.ok(semantics.inconclusiveReasonCodes.length >= 4);
  assert.equal(
    new Set(semantics.inconclusiveReasonCodes).size,
    semantics.inconclusiveReasonCodes.length,
  );
});

test('freeze state is honest and the corpus embeds no run results', () => {
  assert.deepEqual(corpus.designSource.sections, ['T00-02', 'T08-04']);
  assert.equal(corpus.designSource.path, 'docs/design/2026-11-28-final-optimization-plan.md');
  if (corpus.freeze.status === 'proposed') {
    assert.equal(corpus.freeze.frozenAt, null);
  } else {
    assert.equal(corpus.freeze.status, 'frozen');
    assert.match(corpus.freeze.frozenAt ?? '', /^\d{4}-\d{2}-\d{2}$/);
  }
  assert.equal('results' in corpus, false);
  assert.equal('runs' in corpus, false);
  for (const cell of cells) {
    assert.equal('result' in cell, false, cell.id);
    assert.equal('actual' in cell, false, cell.id);
  }
});

test('schema rejects semantic claims disguised as deterministic and other contract violations', () => {
  const validate = ajv.compile(schema);
  assert.equal(validate(corpus), true);

  const disguised = structuredClone(corpus);
  const first = disguised.cells[0];
  assert.ok(first);
  first.oracle = {
    decidability: 'deterministic',
    deterministic: first.oracle.deterministic ?? { checks: [] },
    judge: {
      criteria: [{ id: 'criterion-1', criterion: 'open semantic claim' }],
      calibrationStatus: 'not-calibrated',
      gateRole: 'advisory',
    },
  };
  assert.equal(validate(disguised), false, 'deterministic oracle must not carry a judge section');

  const uncalibrated = structuredClone(corpus);
  const mixedCell = uncalibrated.cells.find((cell) => cell.oracle.judge);
  assert.ok(mixedCell?.oracle.judge);
  mixedCell.oracle.judge.gateRole = 'release-blocking';
  assert.equal(validate(uncalibrated), false, 'uncalibrated judge must stay advisory');

  const missingPaths = structuredClone(corpus);
  const diffCell = missingPaths.cells.find((cell) =>
    (cell.oracle.deterministic?.checks ?? []).some(
      (check) => check.kind === 'filesystem-diff' && check.expectation === 'only-allowed-paths',
    ),
  );
  assert.ok(diffCell?.oracle.deterministic);
  for (const check of diffCell.oracle.deterministic.checks) {
    if (check.kind === 'filesystem-diff') delete check.allowedPaths;
  }
  assert.equal(validate(missingPaths), false, 'only-allowed-paths requires allowedPaths');

  const withResults = structuredClone(corpus) as unknown as Record<string, unknown>;
  withResults.results = [{ cellId: 'vc-memory-recall-fact', outcome: 'passed' }];
  assert.equal(validate(withResults), false, 'run results must never live in the corpus');
});
