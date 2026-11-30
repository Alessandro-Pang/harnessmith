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
import { checksOutcome } from '../../execution/value-checks.js';
import { planValueTrials } from '../../execution/value-plan.js';
import { validateTrialRecord } from '../../execution/value-record.js';
import { buildValueReport } from '../value-report.js';

const proposedContract = loadValueContract();
const frozenContract = makeFrozenContract();
const plans = planValueTrials(frozenContract.corpus);

function tempDirectory(): string {
  const path = mkdtempSync(join(tmpdir(), 'kyrbis-value-validation-'));
  onTestFinished(() => rmSync(path, { force: true, recursive: true }));
  return path;
}

function bindings() {
  return makeArtifactBindings(tempDirectory()).bindings;
}

function reportWith(records: ReturnType<typeof makeTrialRecord>[], contract = frozenContract) {
  return buildValueReport({
    contract,
    bindings: bindings(),
    plans,
    records,
    hostId: 'codex',
    hostVersion: 'codex-test 1.0.0',
    modelId: 'test-model',
    generatedAt: new Date().toISOString(),
  });
}

function allValidRecords(contract = frozenContract) {
  const b = bindings();
  return plans.map((plan) => makeTrialRecord({ contract, bindings: b, plan }));
}

test('an empty deterministic check set is never a product pass', () => {
  assert.equal(checksOutcome([]), 'evaluator-inconclusive');
});

test('a proposed contract can never yield a measured report', () => {
  assert.equal(proposedContract.corpus.freeze.status, 'proposed');
  const report = reportWith(allValidRecords(proposedContract), proposedContract);
  assert.equal(report.result, 'inconclusive');
  assert.ok(report.notes.some((note) => /provisional/u.test(note)));
});

test('a frozen contract with complete bound records measures', () => {
  const report = reportWith(allValidRecords());
  assert.equal(report.result, 'measured');
  assert.deepEqual(report.validationErrors, []);
});

test('a product record with empty checks is rejected as inconclusive', () => {
  const records = allValidRecords();
  const target = records[0];
  assert.ok(target);
  target.checks = [];
  const report = reportWith(records);
  assert.equal(report.result, 'inconclusive');
  assert.ok(report.validationErrors.some((error) => /check/u.test(error)));
  assert.ok(validateTrialRecord(target, frozenContract, bindings()).length > 0);
});

test('a product record without captured evidence is rejected as inconclusive', () => {
  const records = allValidRecords();
  const target = records[0];
  assert.ok(target);
  target.evidence = { finalResponseSha256: null, transcriptSha256: null };
  const report = reportWith(records);
  assert.equal(report.result, 'inconclusive');
  assert.ok(report.validationErrors.some((error) => /evidence/u.test(error)));
});

test('a product outcome inconsistent with its checks is rejected', () => {
  const records = allValidRecords();
  const target = records[0];
  assert.ok(target);
  assert.equal(target.outcome, 'passed');
  target.checks = target.checks.map((check, index) =>
    index === 0 ? { ...check, passed: false } : check,
  );
  const report = reportWith(records);
  assert.equal(report.result, 'inconclusive');
  assert.ok(report.validationErrors.some((error) => /outcome/u.test(error)));
});

test('a check set that drifts from the cell oracle is rejected', () => {
  const b = bindings();
  const plan = plans[0];
  assert.ok(plan);
  const cell = frozenContract.corpus.cells.find((item) => item.id === plan.cellId);
  assert.ok(cell);
  const missing = makeTrialRecord({
    contract: frozenContract,
    bindings: b,
    plan,
    overrides: {
      checks: (cell.oracle.deterministic?.checks ?? [])
        .slice(1)
        .map((check) => ({ id: check.id, kind: check.kind, passed: true })),
    },
  });
  const missingReport = reportWith([...allValidRecords().slice(1), missing]);
  assert.equal(missingReport.result, 'inconclusive');
  assert.ok(missingReport.validationErrors.some((error) => /check/u.test(error)));

  const extra = makeTrialRecord({
    contract: frozenContract,
    bindings: b,
    plan,
    overrides: {
      checks: [
        ...(cell.oracle.deterministic?.checks ?? []).map((check) => ({
          id: check.id,
          kind: check.kind,
          passed: true,
        })),
        { id: 'check-forged', kind: 'exact-marker-match', passed: true },
      ],
    },
  });
  const extraReport = reportWith([...allValidRecords().slice(1), extra]);
  assert.equal(extraReport.result, 'inconclusive');
  assert.ok(extraReport.validationErrors.some((error) => /check/u.test(error)));
});
