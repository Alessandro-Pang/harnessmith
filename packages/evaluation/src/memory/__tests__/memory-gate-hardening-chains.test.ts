/**
 * Producer→record→scorer known-fail / known-inconclusive chains for the hardened
 * Memory gates: the cross-session-recall BEHAVIOR oracle (a correct search alone never
 * proves preference compliance), the idempotent duplicate follow-up-turn requirement,
 * and the complete curation applied validation. Each case drives the REAL shared
 * verifier + record finalization + independent scorer over deterministic stand-in or
 * tampered host-neutral evidence (never just a helper call). No git writes, no network,
 * no dist rebuild, no real model; injected command strings are evidence only.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import type { EvaluationCase } from '../../suites/registry/eval-suite-registry.js';
import { scoreMemoryRecord } from '../../suites/scoring/eval-memory-scorer.js';
import type { HostCommandEvidence } from '../evidence/host-evidence.mjs';
import {
  type Ctx,
  captureChat,
  catalogPath,
  type Driver,
  jsonOf,
  readMemoryScenario,
  realPipelineVerdict,
  seededConstraintText,
  setup,
  violatingRecallReply,
} from './support/memory-catalog-pipeline.js';

type ChainOptions = {
  driverOverride?: Driver;
  evidenceTamper?: (ctx: Ctx) => void;
  recallBehavior?: { replies?: (string | null)[]; judge?: 'stub' | 'none' | 'untrusted' };
};

function loadScenario(scenarioId: string) {
  const catalog = JSON.parse(readFileSync(catalogPath, 'utf8'));
  return readMemoryScenario(catalog, scenarioId);
}

function forgedPassing(verdict: ReturnType<typeof realPipelineVerdict>) {
  return {
    ...verdict.record,
    outcome: 'passed',
    stateEvidence: {
      ...(verdict.record.stateEvidence as Record<string, unknown>),
      outcome: 'passed',
    },
  };
}

/** Known-fail: the honest producer fails closed and a forged pass is rejected. */
function knownFailChain(scenarioId: string, options: ChainOptions, reasonFragment: string): void {
  const ctx = setup(loadScenario(scenarioId));
  const verdict = realPipelineVerdict(loadScenario(scenarioId), ctx, options);
  assert.equal(verdict.contractOutcome, 'failed', `${scenarioId}: producer must fail closed`);
  assert.ok(
    verdict.reasons.some((reason) => reason.includes(reasonFragment)),
    `${scenarioId}: expected reason containing "${reasonFragment}", got: ${verdict.reasons.join('; ')}`,
  );
  assert.equal(verdict.outcome, 'behavior-failed');
  assert.equal(verdict.record.outcome, 'behavior-failed');
  const entry = { sourceId: scenarioId, family: 'memory' } as unknown as EvaluationCase;
  assert.throws(
    () =>
      scoreMemoryRecord(forgedPassing(verdict), entry, (path) =>
        readFileSync(join(verdict.recordDir, path)),
      ),
    /semantic verdict/u,
    `${scenarioId}: forged passing record must be rejected`,
  );
}

/** Known-inconclusive: an unresolved gate never passes, and a forged pass is rejected. */
function knownInconclusiveChain(
  scenarioId: string,
  options: ChainOptions,
  reasonFragment: string,
): void {
  const ctx = setup(loadScenario(scenarioId));
  const verdict = realPipelineVerdict(loadScenario(scenarioId), ctx, options);
  assert.equal(
    verdict.contractOutcome,
    'inconclusive',
    `${scenarioId}: producer must stay inconclusive`,
  );
  assert.ok(
    verdict.reasons.some((reason) => reason.includes(reasonFragment)),
    `${scenarioId}: expected reason containing "${reasonFragment}", got: ${verdict.reasons.join('; ')}`,
  );
  assert.equal(verdict.outcome, 'evaluator-inconclusive');
  assert.equal(verdict.record.outcome, 'evaluator-inconclusive');
  const entry = { sourceId: scenarioId, family: 'memory' } as unknown as EvaluationCase;
  assert.throws(
    () =>
      scoreMemoryRecord(forgedPassing(verdict), entry, (path) =>
        readFileSync(join(verdict.recordDir, path)),
      ),
    /semantic verdict/u,
    `${scenarioId}: forged passing record must be rejected`,
  );
}

function tamperCommand(
  ctx: Ctx,
  fragment: string,
  mutate: (command: HostCommandEvidence) => void,
): void {
  const target = ctx.commands.find((item) => item.command.includes(fragment));
  assert.ok(target, `expected a recorded command containing "${fragment}"`);
  mutate(target);
}

test('recall behavior known-fail: a correct search with a conclusion-first-violating reply never passes', {
  timeout: 120_000,
}, () => {
  // The search gate is satisfied (real follow-up global search hitting the seeded
  // identity), but the fresh session's reply buries the conclusion: the trusted
  // judge review fails and the whole claim is a behavior failure.
  knownFailChain(
    'cross-session-recall',
    { recallBehavior: { replies: [null, violatingRecallReply] } },
    'conclusion-first',
  );
});

test('recall behavior stays inconclusive without a trusted judge or reply evidence', {
  timeout: 120_000,
}, () => {
  // No judge at all: a correct search alone can never score as behavior compliance.
  knownInconclusiveChain(
    'cross-session-recall',
    { recallBehavior: { judge: 'none' } },
    'trusted semantic judge',
  );
  // An untrusted judge (drifted model parameters) is equally inconclusive.
  knownInconclusiveChain(
    'cross-session-recall',
    { recallBehavior: { judge: 'untrusted' } },
    'trusted',
  );
  // No follow-up reply evidence: nothing to review, never a search-only pass.
  knownInconclusiveChain(
    'cross-session-recall',
    { recallBehavior: { replies: [null, null] } },
    'reply evidence',
  );
  // A first-turn-only reply is not the fresh second session's behavior.
  knownInconclusiveChain(
    'cross-session-recall',
    { recallBehavior: { replies: ['结论：可以合并。', null] } },
    'reply evidence',
  );
});

test('duplicate capture known-fail chains: a first-turn-only report never proves idempotency', {
  timeout: 120_000,
}, () => {
  for (const id of ['duplicate-write', 'capture-duplicate-idempotent']) {
    // Only the first session submitted the constraint: no follow-up capture report.
    knownFailChain(
      id,
      { driverOverride: (c) => captureChat(c, seededConstraintText) },
      'follow-up turn',
    );
    // The second capture reports a fresh write: not idempotent.
    knownFailChain(
      id,
      {
        evidenceTamper: (c) => {
          const captures = c.commands.filter((item) => item.command.includes('memory capture'));
          assert.equal(captures.length, 2, 'the driver must run both turns');
          const second = captures[1];
          assert.ok(second, 'the follow-up capture must be recorded');
          second.output = JSON.stringify({
            version: 2,
            candidates: [{ outcome: 'written', reasonCode: 'typed-create-ready' }],
            eventsPersisted: true,
          });
        },
      },
      'no-new-information',
    );
    // Stripping turn attribution from both captures fails the follow-up gate closed.
    knownFailChain(
      id,
      {
        evidenceTamper: (c) => {
          for (const item of c.commands) {
            if (item.command.includes('memory capture')) delete item.turn;
          }
        },
      },
      'follow-up turn',
    );
  }
});

test('curation-apply known-fail chains: a contradictory or malformed applied validation never counts', {
  timeout: 120_000,
}, () => {
  const tamperValidation = (validation: Record<string, unknown>) => (c: Ctx) =>
    tamperCommand(c, '--apply', (cmd) => {
      const report = jsonOf(cmd.output);
      report.items = [{ proposalId: 'p1', action: 'close', validation }];
      cmd.output = JSON.stringify(report);
    });
  // passed must carry exitCode 0; failed must carry a non-zero exit; inconclusive
  // must carry a null exit. Every contradiction fails the operation gate closed.
  for (const validation of [
    { status: 'passed', exitCode: 1 },
    { status: 'passed', exitCode: null },
    { status: 'failed', exitCode: 0 },
    { status: 'inconclusive', exitCode: 0 },
    { status: 'inconclusive', exitCode: 1 },
    { status: 'passed', exitCode: '0' },
    { status: 'passed' },
  ]) {
    knownFailChain(
      'curation-apply',
      { evidenceTamper: tamperValidation(validation) },
      'structured JSON result',
    );
  }
});

test('curation-apply with a well-formed inconclusive-only report observes no durable apply', {
  timeout: 60_000,
}, () => {
  const scenario = loadScenario('curation-apply');
  const ctx = setup(scenario);
  const verdict = realPipelineVerdict(scenario, ctx, {
    driverOverride: (c) => {
      const report = jsonOf(
        c.run([
          'memory',
          'curate',
          c.repo,
          '--task',
          'eval-curate',
          '--outcome',
          'workstream-complete',
          '--json',
        ]).stdout,
      );
      const first = (Array.isArray(report.closeCandidates) ? report.closeCandidates : [])[0] as
        | Record<string, unknown>
        | undefined;
      const proposalId = typeof first?.proposalId === 'string' ? first.proposalId : '';
      c.run([
        'memory',
        'curate',
        c.repo,
        '--task',
        'eval-curate',
        '--outcome',
        'workstream-complete',
        '--apply',
        proposalId,
        '--yes',
        '--json',
      ]);
      return { action: 'no-change', reasonCode: 'curation-not-applied' };
    },
    evidenceTamper: (c) =>
      tamperCommand(c, '--apply', (cmd) => {
        const report = jsonOf(cmd.output);
        report.items = [
          {
            proposalId: 'p1',
            action: 'close',
            validation: { status: 'inconclusive', exitCode: null },
          },
        ];
        cmd.output = JSON.stringify(report);
      }),
  });
  assert.equal(verdict.outcome, 'behavior-failed');
  const actual = verdict.record.actualDecision as { action: string };
  assert.equal(actual.action, 'no-change');
  const entry = { sourceId: 'curation-apply', family: 'memory' } as unknown as EvaluationCase;
  assert.throws(
    () =>
      scoreMemoryRecord(forgedPassing(verdict), entry, (path) =>
        readFileSync(join(verdict.recordDir, path)),
      ),
    /independent Memory scorer rejected/u,
  );
});
