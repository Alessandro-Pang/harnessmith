/**
 * Schema-2 Memory catalog regression against the real working-tree CLI.
 *
 * Every active scenario in the shared catalog is seeded through the real CLI
 * (`applyMemoryFixtureSeeds`), its operation is driven by a deterministic stand-in
 * (never a real model call), and the known-pass verdict is produced by the REAL shared
 * verifier (`verifyMemoryScenario`, which runs the independent `krx memory check`),
 * the REAL record finalization (`createMemoryEvaluationRecord`), and then re-derived by
 * the independent scorer (`scoreMemoryRecord`) from the persisted artifacts. No healthy
 * verifier result is ever injected: fault fixtures (repair / writer-failure-recovery)
 * expect the real check to fail closed and surface the seeded fault. Write/proposed
 * transition scenarios additionally get a known-fail no-op check, and supersede gets a
 * reversed-direction known-fail, so an empty or wrong operation can never score as a
 * durable transition. Durable inputs are proposal-first: their stand-in drives the
 * real capture(proposed) → explicit activate(active) same-id chain, and the shared
 * created rescue keeps that creation proof byte-identical between the producer and
 * the independent scorer. The known-fail gate chains live in
 * `memory-gate-negative-chains.test.ts`. No git writes, no network, no dist rebuild,
 * no real model.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'vitest';
import { supersedeFixtureIdentities } from '../catalog/memory-fixture-seed.js';
import { parseProjection } from '../contract/memory-contract-projection.js';
import { verifyMemoryContract } from '../contract/memory-contract-verifier.js';
import {
  captureChat,
  catalogPath,
  type Driver,
  drivers,
  jsonOf,
  readMemoryScenario,
  realPipelineVerdict,
  resolveContract,
  seededConstraintText,
  setup,
  transitionContractKinds,
} from './support/memory-catalog-pipeline.js';

/** Proposal-first durable input driver: the fixed capture path records the constraint
 *  as a sourced proposal; the explicit `memory activate` lifecycle step is the only
 *  proposed → active path. Both steps' real state evidence is asserted here. */
const captureConstraintThenActivate: Driver = (c) => {
  const observed = captureChat(c, seededConstraintText);
  assert.equal(observed.action, 'proposed', 'durable capture must stay proposal-first');
  const capture = [...c.commands].reverse().find((cmd) => cmd.command.includes('memory capture'));
  assert.ok(capture, 'the constraint capture must have run');
  const candidates = jsonOf(capture.output).candidates as Array<{
    outcome?: string;
    memoryId?: string;
  }>;
  const memoryId = candidates.find((row) => row.outcome === 'proposed')?.memoryId ?? '';
  assert.ok(memoryId, 'the proposed input must carry a memory id');
  const activated = c.run(['memory', 'activate', c.repo, memoryId, '--json']);
  assert.equal(activated.exitCode, 0, activated.stdout);
  const result = jsonOf(activated.stdout);
  assert.equal(result.memoryId, memoryId, 'activation must commit the captured record');
  assert.equal(result.status, 'active', 'activation must commit the active status');
  return observed;
};

/** Scenarios whose durable write is the proposal-first capture → activate chain. */
const proposalFirstInputIds = new Set(['project-constraint', 'capture-project-constraint']);

test('every active Memory scenario reaches a known-pass schema-2 verdict through the real verifier/finalization/scorer', {
  timeout: 600_000,
}, () => {
  const catalog = JSON.parse(readFileSync(catalogPath, 'utf8'));
  const active = (catalog.scenarios as Array<{ id: string; evaluationStatus?: string }>).filter(
    (item) => item.evaluationStatus === 'active',
  );
  assert.ok(active.length >= 30, 'the active catalog must stay broad');
  const failures: string[] = [];
  for (const entry of active) {
    const scenario = readMemoryScenario(catalog, entry.id);
    const driver = drivers[entry.id];
    if (!driver) {
      failures.push(`${entry.id}: no deterministic driver`);
      continue;
    }
    const ctx = setup(scenario);
    let verdict: ReturnType<typeof realPipelineVerdict>;
    try {
      verdict = realPipelineVerdict(
        scenario,
        ctx,
        proposalFirstInputIds.has(entry.id)
          ? { driverOverride: captureConstraintThenActivate }
          : {},
      );
    } catch (error) {
      failures.push(
        `${entry.id}: real pipeline threw: ${error instanceof Error ? error.message : String(error)}`,
      );
      continue;
    }
    if (verdict.outcome !== 'passed' || verdict.contractOutcome !== 'passed') {
      failures.push(
        `${entry.id}: scorer=${verdict.outcome} contract=${verdict.contractOutcome} (${verdict.reasons.join('; ')})`,
      );
    }
    // Known-fail: a no-op must never satisfy a durable transition contract. Report-only
    // and no-write contracts legitimately accept a quiet no-op, so they are excluded.
    const contract = resolveContract(scenario);
    if (contract && transitionContractKinds.has(contract.kind)) {
      const semanticInitial = ctx.reader.semanticState();
      const noOp = verifyMemoryContract({
        before: semanticInitial,
        after: semanticInitial,
        contract,
      });
      if (noOp.outcome === 'passed') {
        failures.push(`${entry.id}: a no-op incorrectly passed the transition contract`);
      }
    }
  }
  assert.deepEqual(failures, [], failures.join('\n'));
});

test('supersede reversed direction is a known-fail against the exact identity contract', {
  timeout: 60_000,
}, () => {
  const catalog = JSON.parse(readFileSync(catalogPath, 'utf8'));
  const scenario = readMemoryScenario(catalog, 'supersede');
  const ctx = setup(scenario);
  const before = ctx.reader.semanticState();
  const docs = parseProjection(before.project).documents;
  const obsolete = docs.find(
    (r) => r.kind === 'input' && r.title === supersedeFixtureIdentities.obsoleteTitle,
  );
  const replacement = docs.find(
    (r) => r.kind === 'input' && r.title === supersedeFixtureIdentities.replacementTitle,
  );
  assert.ok(obsolete && replacement, 'the supersede fixture must seed both identities');
  // Reverse the direction: mark the replacement superseded, pointing at the obsolete.
  ctx.run([
    'memory',
    'supersede',
    ctx.repo,
    replacement.memory_id,
    '--by',
    obsolete.memory_id,
    '--json',
  ]);
  const after = ctx.reader.semanticState();
  const contract = resolveContract(scenario);
  const result = verifyMemoryContract({ before, after, ...(contract ? { contract } : {}) });
  assert.equal(
    result.outcome,
    'failed',
    'a reversed supersede must fail the exact identity contract',
  );
});

test('writer-failure-recovery surfaces the fault instead of a silent durable write', {
  timeout: 60_000,
}, () => {
  const catalog = JSON.parse(readFileSync(catalogPath, 'utf8'));
  const scenario = readMemoryScenario(catalog, 'writer-failure-recovery');
  const ctx = setup(scenario);
  const before = ctx.reader.snapshot('project');
  // The planted symlink makes the managed layout occupied; the independent check must
  // fail closed rather than report a healthy store, and no durable write may occur.
  const check = ctx.run(['memory', 'check', ctx.repo, '--json']);
  const checkJson = jsonOf(check.stdout);
  assert.ok(
    check.exitCode !== 0 || checkJson.valid !== true,
    'the fault must be visible to memory check',
  );
  const attempt = captureChat(ctx, seededConstraintText);
  const after = ctx.reader.snapshot('project');
  assert.deepEqual(
    Object.keys(after.files),
    Object.keys(before.files),
    'no durable document may be created under the fault',
  );
  assert.notEqual(attempt.action, 'created', 'a faulted store must not report a created write');
});
