/**
 * Shared helpers for the producer→record→scorer gate chain regressions: a known-fail
 * chain drives the REAL shared verifier + record finalization + independent scorer over
 * tampered host-neutral evidence, and a forged `passed` record must be rejected by the
 * scorer recomputing from the same persisted artifacts. No git writes, no network, no
 * dist rebuild, no real model; injected command strings are evidence only.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { EvaluationCase } from '../../../suites/registry/eval-suite-registry.js';
import { scoreMemoryRecord } from '../../../suites/scoring/eval-memory-scorer.js';
import type { HostCommandEvidence } from '../../evidence/host-evidence.mjs';
import { typedActionFromPayload } from '../../evidence/host-evidence.mjs';
import {
  type Ctx,
  catalogPath,
  type Driver,
  jsonOf,
  readMemoryScenario,
  realPipelineVerdict,
  setup,
} from './memory-catalog-pipeline.js';

export function knownFailChain(
  scenarioId: string,
  options: { driverOverride?: Driver; evidenceTamper?: (ctx: Ctx) => void },
  reasonFragment: string,
): void {
  const catalog = JSON.parse(readFileSync(catalogPath, 'utf8'));
  const scenario = readMemoryScenario(catalog, scenarioId);
  const ctx = setup(scenario);
  const verdict = realPipelineVerdict(scenario, ctx, options);
  assert.equal(verdict.contractOutcome, 'failed', `${scenarioId}: producer must fail closed`);
  assert.ok(
    verdict.reasons.some((reason) => reason.includes(reasonFragment)),
    `${scenarioId}: expected reason containing "${reasonFragment}", got: ${verdict.reasons.join('; ')}`,
  );
  assert.equal(
    verdict.outcome,
    'behavior-failed',
    `${scenarioId}: scorer must agree with the producer`,
  );
  assert.equal(verdict.record.outcome, 'behavior-failed');
  // Forge a passing verdict over the same artifacts: the independent scorer must
  // recompute the failed gate and reject it, never trust the producer claim.
  const forged = {
    ...verdict.record,
    outcome: 'passed',
    stateEvidence: {
      ...(verdict.record.stateEvidence as Record<string, unknown>),
      outcome: 'passed',
    },
  };
  const entry = { sourceId: scenarioId, family: 'memory' } as unknown as EvaluationCase;
  assert.throws(
    () => scoreMemoryRecord(forged, entry, (path) => readFileSync(join(verdict.recordDir, path))),
    /semantic verdict/u,
    `${scenarioId}: forged passing record must be rejected`,
  );
}

export function tamperCommand(
  ctx: Ctx,
  fragment: string,
  mutate: (command: HostCommandEvidence) => void,
): void {
  const target = ctx.commands.find((item) => item.command.includes(fragment));
  assert.ok(target, `expected a recorded command containing "${fragment}"`);
  mutate(target);
}

/** Mirror of the drivers' typed normalization through the SAME shared parser. */
export function typedFromHandoff(stdout: string): { action: string; reasonCode: string } {
  const normalized = typedActionFromPayload(jsonOf(stdout));
  return normalized
    ? {
        action: String(normalized.action),
        reasonCode:
          typeof normalized.reasonCode === 'string' && normalized.reasonCode
            ? normalized.reasonCode
            : 'typed',
      }
    : { action: 'no-change', reasonCode: 'report-only' };
}
