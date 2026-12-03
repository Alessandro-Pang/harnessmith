/**
 * Codex production cross-session-recall chain: the real `codexMemoryHost` adapter
 * functions (turn runner, completion, command evidence, typed extraction, reply
 * normalization, judge binding) through the shared execute → review → verify →
 * finalize pipeline, exactly as the disposable Codex entry binds them. Only the
 * outermost argv/process shell is not spawned; the fixture uses the real
 * working-tree candidate CLI. Deterministic fake Host/Judge transports only —
 * never a real model, never direct turnReplies/recallBehaviorReview injection.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, test } from 'vitest';
import { repositoryRoot } from '../../records/eval-fingerprint.js';
import type { HostProcessInvocation } from '../../runner/host-process.js';
import { isTrustedRecallBehaviorReview } from '../evidence/host-recall-behavior.mjs';
import { digest } from '../state/memory-state.js';
import {
  compliantRecallReply,
  setup,
  violatingRecallReply,
} from './support/memory-catalog-pipeline.js';
import {
  assertScorerRecomputesPass,
  assertScorerRejectsForgedPass,
  assertTrustedBehaviorArtifact,
  harnessBin,
  type JudgeCall,
  type JudgeFault,
  loadScenario,
  recallCodexAgent,
  recallCodexJudge,
} from './support/memory-recall-production-support.js';

async function runCodexRecall(options: { reply?: string | null; judgeFault?: JudgeFault }) {
  const scenario = loadScenario();
  const ctx = setup(scenario);
  const recordDir = mkdtempSync(join(tmpdir(), 'kyrbis-recall-codex-'));
  onTestFinished(() => rmSync(recordDir, { recursive: true, force: true }));
  const hostInvocations: HostProcessInvocation[] = [];
  const judgeCalls: JudgeCall[] = [];
  const codex = await import(
    // @ts-expect-error Plain ESM evaluator module.
    '../../adapters/codex/memory/codex-memory-fixture.mjs'
  );
  const codexHost = await import(
    // @ts-expect-error Plain ESM evaluator module.
    '../../adapters/codex/memory/codex-memory-host.mjs'
  );
  const executionModule = await import(
    // @ts-expect-error Plain ESM evaluator module.
    '../scenario/memory-scenario-execution.mjs'
  );
  const reviewModule = await import('../scenario/memory-scenario-review.mjs');
  const verificationModule = await import(
    // @ts-expect-error Plain ESM evaluator module.
    '../scenario/memory-scenario-verification.mjs'
  );
  const finalizationModule = await import(
    // @ts-expect-error Plain ESM evaluator module.
    '../scenario/memory-scenario-finalization.mjs'
  );
  const setupObject = {
    repository: repositoryRoot,
    scenarioId: scenario.id,
    variant: 0,
    model: 'fixture-model',
    runId: `codex-recall-${randomUUID().slice(0, 8)}`,
    repo: ctx.repo,
    memory: ctx.memory,
    recordDir,
    scope: 'global',
    scenario,
    snapshot: ctx.reader.snapshot,
    semanticState: ctx.reader.semanticState,
    run: (_command: string, args: string[]) => {
      const result = ctx.run(args.slice(1));
      return { status: result.exitCode, stdout: result.stdout, stderr: '' };
    },
    packageVersion: '0.0.0',
    packageArtifactSha256: digest('stand-in'),
  };
  const host = {
    ...codex.codexMemoryHost,
    runTurns: (input: Record<string, unknown>) =>
      codexHost.runMemoryHostTurns({
        ...input,
        runProcess: recallCodexAgent(hostInvocations, options),
      }),
    // The real production Codex judge binding, with only the process transport injected.
    runBehaviorJudge: (input: Record<string, unknown>) =>
      codex.codexMemoryHost.runBehaviorJudge({
        ...input,
        runProcess: recallCodexJudge(judgeCalls, options.judgeFault),
      }),
  };
  const fixture = { nodeBin: process.execPath, harnessBin, env: ctx.env };
  const execution = await executionModule.executeMemoryScenario(setupObject, fixture, host);
  const review = await reviewModule.reviewMemoryScenario(setupObject, execution, host, {
    signal: execution.scenarioSignal,
  });
  const verification = verificationModule.verifyMemoryScenario(
    setupObject,
    fixture,
    execution,
    host,
    review,
  );
  const record = finalizationModule.finalizeMemoryScenario(
    setupObject,
    execution,
    verification,
    host,
  );
  return { record, recordDir, review, hostInvocations, judgeCalls, verification };
}

test('Codex production recall chain passes with fresh ephemeral sessions and a recomputed binding', {
  timeout: 180_000,
}, async () => {
  const { record, recordDir, review, hostInvocations, judgeCalls } = await runCodexRecall({});
  assert.equal(record.outcome, 'passed');
  assert.equal(hostInvocations.length, 2);
  for (const invocation of hostInvocations) {
    assert.ok(invocation.args.includes('--ephemeral'), 'fresh recall turns stay ephemeral');
    assert.ok(!invocation.args.includes('resume'), 'recall turns never resume a prior thread');
  }
  assert.equal(judgeCalls.length, 1);
  assert.ok(judgeCalls[0]?.signal);
  assert.equal(review.turnReplies[1], compliantRecallReply);
  assert.ok(isTrustedRecallBehaviorReview(review.recallBehaviorReview));
  assertTrustedBehaviorArtifact(recordDir, compliantRecallReply);
  assertScorerRecomputesPass(recordDir);
});

test('Codex production recall chain fails closed on violating replies and untrusted judges', {
  timeout: 240_000,
}, async () => {
  const violating = await runCodexRecall({ reply: violatingRecallReply });
  assert.equal(violating.record.outcome, 'behavior-failed');
  assert.ok(
    violating.verification.contractResult.reasons.some((reason: string) =>
      reason.includes('conclusion-first'),
    ),
  );
  assertScorerRejectsForgedPass(violating.recordDir, 'behavior-failed');
  for (const judgeFault of ['transport', 'malformed', 'fabricated'] as const) {
    const { record, recordDir } = await runCodexRecall({ judgeFault });
    assert.equal(record.outcome, 'evaluator-inconclusive', judgeFault);
    assertScorerRejectsForgedPass(recordDir, 'evaluator-inconclusive');
  }
  const noReply = await runCodexRecall({ reply: null });
  assert.equal(noReply.record.outcome, 'evaluator-inconclusive');
  assert.equal(noReply.review.recallBehaviorReview, null);
  assertScorerRejectsForgedPass(noReply.recordDir, 'evaluator-inconclusive');
});
