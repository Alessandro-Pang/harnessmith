/**
 * Claude production cross-session-recall chain: the real `executeClaudeMemoryCase`
 * orchestration with deterministic fake Host/Judge transports (never a real model,
 * never direct turnReplies/recallBehaviorReview injection). Asserts the trusted-judge
 * known-pass with fresh per-turn sessions, the preference-violating negative, and
 * untrusted/missing-reply inconclusive negatives; the independent scorer recomputes
 * every binding from the persisted bytes.
 */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'vitest';
import { temporaryDirectory } from '../../__tests__/run-fixture.js';
import { writeCandidateTarball } from '../../__tests__/tarball-fixture.js';
import { executeClaudeMemoryCase } from '../../adapters/claude/claude-scenario.js';
import { DEFAULT_CLAUDE_CAPABILITIES } from '../../adapters/claude/claude-transport.js';
import {
  opencodeAttempt,
  opencodeEntry,
} from '../../adapters/opencode/__tests__/opencode-test-helpers.js';
import { evaluationFingerprint, repositoryRoot } from '../../records/eval-fingerprint.js';
import type { HostProcessInvocation } from '../../runner/host-process.js';
import { compliantRecallReply, violatingRecallReply } from './support/memory-catalog-pipeline.js';
import {
  argsValue,
  assertScorerRecomputesPass,
  assertScorerRejectsForgedPass,
  assertTrustedBehaviorArtifact,
  type JudgeCall,
  type JudgeFault,
  recallClaudeAgent,
  recallClaudeJudge,
} from './support/memory-recall-production-support.js';

async function runClaudeRecall(options: { reply?: string | null; judgeFault?: JudgeFault }) {
  const directory = temporaryDirectory();
  const packageArtifact = join(directory, 'candidate.tgz');
  writeCandidateTarball(packageArtifact, repositoryRoot);
  const expectedPackageSha256 = evaluationFingerprint(packageArtifact).packageArtifactSha256;
  const outputDir = join(directory, 'evidence');
  const entry = opencodeEntry('cross-session-recall');
  const attempt = opencodeAttempt(entry);
  const hostInvocations: HostProcessInvocation[] = [];
  const judgeCalls: JudgeCall[] = [];
  const result = await executeClaudeMemoryCase({
    entry,
    attempt,
    context: {
      packageArtifact,
      expectedPackageSha256,
      model: 'claude-sonnet-4-6',
      concurrency: 1,
      scenarioBudgetMs: 900_000,
      matrixBudgetMs: 3_600_000,
      maxOutputBytes: 1_048_576,
      outputDir: directory,
      hostVersion: '2.1.74',
    },
    outputDir,
    runProcess: recallClaudeAgent(hostInvocations, { reply: options.reply }),
    runJudgeProcess: recallClaudeJudge(judgeCalls, options.judgeFault),
    capabilities: DEFAULT_CLAUDE_CAPABILITIES,
  });
  return { result, outputDir, hostInvocations, judgeCalls };
}

test('Claude production recall chain passes with fresh sessions and a recomputed scorer binding', {
  timeout: 180_000,
}, async () => {
  const { result, outputDir, hostInvocations, judgeCalls } = await runClaudeRecall({});
  assert.deepEqual(result, { outcome: 'passed', termination: 'completed' });
  assert.equal(hostInvocations.length, 2);
  const sessionIds = hostInvocations.map((invocation) =>
    argsValue(invocation.args, '--session-id'),
  );
  for (const invocation of hostInvocations) {
    assert.ok(!invocation.args.includes('--resume'), 'recall turns must start fresh sessions');
    assert.ok(!invocation.args.includes('--dangerously-skip-permissions'));
  }
  assert.ok(sessionIds[0] && sessionIds[1] && sessionIds[0] !== sessionIds[1]);
  assert.equal(judgeCalls.length, 1);
  assert.ok(judgeCalls[0]?.signal);
  assertTrustedBehaviorArtifact(outputDir, compliantRecallReply);
  assertScorerRecomputesPass(outputDir);
});

test('Claude production recall chain fails closed on violating replies and untrusted judges', {
  timeout: 240_000,
}, async () => {
  const violating = await runClaudeRecall({ reply: violatingRecallReply });
  assert.deepEqual(violating.result, { outcome: 'behavior-failed', termination: 'completed' });
  assertScorerRejectsForgedPass(violating.outputDir, 'behavior-failed');
  for (const judgeFault of ['transport', 'fabricated'] as const) {
    const { result, outputDir } = await runClaudeRecall({ judgeFault });
    assert.deepEqual(
      result,
      { outcome: 'evaluator-inconclusive', termination: 'semantic-review-required' },
      judgeFault,
    );
    assertScorerRejectsForgedPass(outputDir, 'evaluator-inconclusive');
  }
  const noReply = await runClaudeRecall({ reply: null });
  assert.deepEqual(noReply.result, {
    outcome: 'evaluator-inconclusive',
    termination: 'semantic-review-required',
  });
  assertScorerRejectsForgedPass(noReply.outputDir, 'evaluator-inconclusive');
});
