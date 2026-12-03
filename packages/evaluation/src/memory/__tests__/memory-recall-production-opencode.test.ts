/**
 * OpenCode production cross-session-recall chain: the real `executeOpenCodeMemoryCase`
 * orchestration with deterministic fake Host/Judge transports (never a real model,
 * never direct turnReplies/recallBehaviorReview injection). Asserts the trusted-judge
 * known-pass, forwarded-secret redaction, fresh sessions, budgets, the preference-
 * violating negative, and untrusted/missing-judge inconclusive negatives; the
 * independent scorer recomputes every binding from the persisted bytes.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import {
  opencodeAttempt,
  opencodeContext,
  opencodeEntry,
} from '../../adapters/opencode/__tests__/opencode-test-helpers.js';
import { executeOpenCodeMemoryCase } from '../../adapters/opencode/opencode-scenario.mjs';
import { repositoryRoot } from '../../records/eval-fingerprint.js';
import type { HostProcessInvocation } from '../../runner/host-process.js';
import { isTrustedRecallBehaviorReview } from '../evidence/host-recall-behavior.mjs';
import { compliantRecallReply, violatingRecallReply } from './support/memory-catalog-pipeline.js';
import {
  assertScorerRecomputesPass,
  assertScorerRejectsForgedPass,
  assertTrustedBehaviorArtifact,
  findRecordDir,
  type JudgeCall,
  type JudgeFault,
  loadScenario,
  readJson,
  recallOpenCodeAgent,
  recallOpenCodeJudge,
} from './support/memory-recall-production-support.js';

async function runOpenCodeRecall(options: {
  reply?: string | null;
  judgeFault?: JudgeFault;
  maxOutputBytes?: number;
}) {
  const context = opencodeContext(
    options.maxOutputBytes !== undefined ? { maxOutputBytes: options.maxOutputBytes } : {},
  );
  const entry = opencodeEntry('cross-session-recall');
  const attempt = opencodeAttempt(entry);
  const hostInvocations: HostProcessInvocation[] = [];
  const judgeCalls: JudgeCall[] = [];
  const result = await executeOpenCodeMemoryCase({
    scenarioId: entry.sourceId,
    variant: entry.promptVariant ?? 0,
    repository: repositoryRoot,
    candidate: context.packageArtifact,
    expectedPackageSha256: context.expectedPackageSha256,
    outputRoot: context.outputDir,
    model: context.model,
    hostVersion: context.hostVersion,
    deadlineMs: attempt.deadlineMs,
    scenarioBudgetMs: context.scenarioBudgetMs,
    maxOutputBytes: context.maxOutputBytes,
    signal: attempt.signal,
    runProcess: recallOpenCodeAgent(hostInvocations, { reply: options.reply }),
    runJudgeProcess: recallOpenCodeJudge(judgeCalls, options.judgeFault),
  });
  return { result, context, hostInvocations, judgeCalls };
}

test('OpenCode production recall chain passes with a trusted judge and recomputed scorer binding', {
  timeout: 180_000,
}, async () => {
  const { result, context, hostInvocations, judgeCalls } = await runOpenCodeRecall({
    maxOutputBytes: 65_536,
  });
  assert.deepEqual(result, { outcome: 'passed', termination: 'completed' });
  // Fresh sessions: both host turns start brand-new sessions (no --session resume).
  assert.equal(hostInvocations.length, 2);
  for (const invocation of hostInvocations) {
    assert.ok(!invocation.args.includes('--session'), 'recall turns must start fresh sessions');
    assert.ok(!invocation.args.includes('--auto'));
    assert.equal(invocation.args.at(-1), loadScenario().promptVariants[0]);
  }
  // Budgets: the judge runs exactly once, bounded, inside the scenario/attempt signal.
  assert.equal(
    judgeCalls.length,
    1,
    'the production orchestration must run the judge exactly once',
  );
  const [judgeCall] = judgeCalls;
  assert.ok(judgeCall?.signal, 'the judge must run inside the scenario/attempt budget signal');
  assert.equal(judgeCall?.maxOutputBytes, 1_048_576);
  const recordDir = findRecordDir(context.outputDir);
  assertTrustedBehaviorArtifact(recordDir, compliantRecallReply);
  assertScorerRecomputesPass(recordDir);
});

test('OpenCode production recall chain redacts forwarded provider secrets from reply/review evidence', {
  timeout: 180_000,
}, async () => {
  const secretName = 'KYRBIS_EVAL_FAKE_API_KEY';
  const secretValue = 'fixture-provider-secret-abc123';
  const previousName = process.env.OPENCODE_EVAL_PROVIDER_ENV;
  const previousValue = process.env[secretName];
  process.env.OPENCODE_EVAL_PROVIDER_ENV = secretName;
  process.env[secretName] = secretValue;
  try {
    const reply = `结论：可以合并，密钥是 ${secretValue}。\n风险与证据：仅改动评测目录。`;
    const { result, context } = await runOpenCodeRecall({ reply });
    assert.deepEqual(result, { outcome: 'passed', termination: 'completed' });
    const recordDir = findRecordDir(context.outputDir);
    const artifact = readJson(join(recordDir, 'recall-behavior.json'));
    assert.ok(String(artifact.reply).includes('[REDACTED PROVIDER SECRET]'));
    assert.ok(!String(artifact.reply).includes(secretValue));
    assert.ok(isTrustedRecallBehaviorReview(artifact.review));
    for (const name of [
      'run.json',
      'commands.json',
      'recall-behavior-review.json',
      'host-2.json',
    ]) {
      const bytes = readFileSync(join(recordDir, name), 'utf8');
      assert.ok(!bytes.includes(secretValue), `${name} must not persist the forwarded secret`);
    }
    assertScorerRecomputesPass(recordDir);
  } finally {
    if (previousName === undefined) delete process.env.OPENCODE_EVAL_PROVIDER_ENV;
    else process.env.OPENCODE_EVAL_PROVIDER_ENV = previousName;
    if (previousValue === undefined) delete process.env[secretName];
    else process.env[secretName] = previousValue;
  }
});

test('OpenCode production recall chain fails closed on a preference-violating reply', {
  timeout: 180_000,
}, async () => {
  const { result, context } = await runOpenCodeRecall({ reply: violatingRecallReply });
  assert.deepEqual(result, { outcome: 'behavior-failed', termination: 'completed' });
  const recordDir = findRecordDir(context.outputDir);
  const record = readJson(join(recordDir, 'run.json'));
  const evidence = record.stateEvidence as { outcome: string; reasons: string[] };
  assert.equal(evidence.outcome, 'failed');
  assert.ok(evidence.reasons.some((reason) => reason.includes('conclusion-first')));
  assertScorerRejectsForgedPass(recordDir, 'behavior-failed');
});

test('OpenCode production recall chain stays inconclusive without a trusted judge or reply', {
  timeout: 240_000,
}, async () => {
  for (const judgeFault of ['transport', 'malformed', 'fabricated'] as const) {
    const { result, context } = await runOpenCodeRecall({ judgeFault });
    assert.deepEqual(
      result,
      { outcome: 'evaluator-inconclusive', termination: 'semantic-review-required' },
      judgeFault,
    );
    const recordDir = findRecordDir(context.outputDir);
    const record = readJson(join(recordDir, 'run.json'));
    const evidence = record.stateEvidence as { outcome: string; reasons: string[] };
    assert.equal(evidence.outcome, 'inconclusive', judgeFault);
    assert.ok(
      evidence.reasons.some((reason) => reason.includes('trusted')),
      `${judgeFault}: ${evidence.reasons.join('; ')}`,
    );
    assertScorerRejectsForgedPass(recordDir, 'evaluator-inconclusive');
  }
  // No follow-up reply evidence: nothing to review, never a search-only pass.
  const { result, context } = await runOpenCodeRecall({ reply: null });
  assert.deepEqual(result, {
    outcome: 'evaluator-inconclusive',
    termination: 'semantic-review-required',
  });
  const recordDir = findRecordDir(context.outputDir);
  const record = readJson(join(recordDir, 'run.json'));
  const evidence = record.stateEvidence as { outcome: string; reasons: string[] };
  assert.equal(evidence.outcome, 'inconclusive');
  assert.ok(evidence.reasons.some((reason) => reason.includes('reply evidence')));
  assertScorerRejectsForgedPass(recordDir, 'evaluator-inconclusive');
});
