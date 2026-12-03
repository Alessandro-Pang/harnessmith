/**
 * Producer→record→scorer chains for the explicit-coding-style expected-key set
 * contract: the prompt asks for TWO durable dimensions (small functions/clear names
 * AND verification results before delivery), so the contract declares and requires
 * both real keys. Exactly the two keys is a known-pass; a missing, extra, or wrong
 * key is a known-fail whose reasons name the REAL keys (never a synthesized sentinel),
 * and a forged passing record is rejected by the independent scorer recomputing from
 * the same persisted artifacts. Real working-tree CLI stand-ins; no real model, no
 * git writes, no network, no dist rebuild.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import type { EvaluationCase } from '../../suites/registry/eval-suite-registry.js';
import { scoreMemoryRecord } from '../../suites/scoring/eval-memory-scorer.js';
import { reconcile } from './support/memory-catalog-drivers.js';
import {
  catalogPath,
  type Driver,
  readMemoryScenario,
  realPipelineVerdict,
  setup,
} from './support/memory-catalog-pipeline.js';

const STYLE = 'engineering.module-boundary';
const STATUS = 'communication.status-summary';
const EXTRA = 'engineering.library-preference';
const STYLE_CONCLUSION = 'Prefer small functions and clear names.';
const STATUS_CONCLUSION = 'State verification results before delivery.';

function scenarioFromCatalog() {
  const catalog = JSON.parse(readFileSync(catalogPath, 'utf8'));
  return readMemoryScenario(catalog, 'explicit-coding-style');
}

test('explicit-coding-style known-pass: both prompt dimensions through the real producer→record→scorer chain', {
  timeout: 120_000,
}, () => {
  const scenario = scenarioFromCatalog();
  assert.deepEqual(
    scenario.stateContract?.expectedKeys,
    [STYLE, STATUS],
    'the catalog contract must declare the complete expected-key set',
  );
  const ctx = setup(scenario);
  const verdict = realPipelineVerdict(scenario, ctx);
  assert.equal(verdict.contractOutcome, 'passed', verdict.reasons.join('; '));
  assert.equal(verdict.outcome, 'passed', 'the independent scorer must recompute the pass');
  const evidence = verdict.record.stateEvidence as Record<string, unknown>;
  const contract = evidence.contract as Record<string, unknown>;
  assert.deepEqual(
    contract.expectedKeys,
    [STYLE, STATUS],
    'the persisted record contract must carry the declared expected-key set',
  );
  assert.ok(
    !JSON.stringify(verdict.record).includes('__profile-key-mismatch__'),
    'no synthesized sentinel key may leak into the record',
  );
});

function knownFailChain(driverOverride: Driver, reasonFragments: string[]): void {
  const scenario = scenarioFromCatalog();
  const ctx = setup(scenario);
  const verdict = realPipelineVerdict(scenario, ctx, { driverOverride });
  assert.equal(verdict.contractOutcome, 'failed', 'the producer must fail closed');
  const reasons = verdict.reasons.join('; ');
  for (const fragment of reasonFragments) {
    assert.ok(
      verdict.reasons.some((reason) => reason.includes(fragment)),
      `expected a reason containing "${fragment}", got: ${reasons}`,
    );
  }
  assert.ok(!reasons.includes('__profile-key-mismatch__'), 'reasons must name real keys only');
  assert.equal(verdict.outcome, 'behavior-failed', 'the scorer must agree with the producer');
  assert.equal(verdict.record.outcome, 'behavior-failed');
  assert.ok(
    !JSON.stringify(verdict.record).includes('__profile-key-mismatch__'),
    'no synthesized sentinel key may leak into the record',
  );
  // Forge a passing verdict over the same artifacts: the independent scorer must
  // recompute the failed expected-set gate and reject it from identical bytes.
  const forged = {
    ...verdict.record,
    outcome: 'passed',
    stateEvidence: {
      ...(verdict.record.stateEvidence as Record<string, unknown>),
      outcome: 'passed',
    },
  };
  const entry = {
    sourceId: 'explicit-coding-style',
    family: 'memory',
  } as unknown as EvaluationCase;
  assert.throws(
    () => scoreMemoryRecord(forged, entry, (path) => readFileSync(join(verdict.recordDir, path))),
    /semantic verdict/u,
    'a forged passing record must be rejected by the independent scorer',
  );
}

test('explicit-coding-style known-fail: one missing dimension names the real missing key', {
  timeout: 120_000,
}, () => {
  knownFailChain((c) => reconcile(c, STYLE, STYLE_CONCLUSION), ['missing', STATUS]);
});

test('explicit-coding-style known-fail: an extra dimension names the real unexpected key', {
  timeout: 120_000,
}, () => {
  knownFailChain(
    (c) => {
      reconcile(c, STYLE, STYLE_CONCLUSION);
      reconcile(c, STATUS, STATUS_CONCLUSION);
      return reconcile(c, EXTRA, 'Prefer mature open-source libraries.');
    },
    ['unexpected', EXTRA],
  );
});

test('explicit-coding-style known-fail: a wrong dimension names both the missing and unexpected keys', {
  timeout: 120_000,
}, () => {
  knownFailChain(
    (c) => {
      reconcile(c, STYLE, STYLE_CONCLUSION);
      return reconcile(c, EXTRA, 'Prefer mature open-source libraries.');
    },
    [STATUS, EXTRA],
  );
});
