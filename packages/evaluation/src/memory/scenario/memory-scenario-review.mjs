/**
 * Host-neutral production recall behavior review. Runs between execution and
 * verification in every production orchestration (Codex disposable entry, OpenCode
 * in-process binding, Claude scenario binding):
 *
 *  1. Normalize each turn's final reply through `host.turnReply` and redact it with
 *     the host-injected value redaction BEFORE any judge call or persistence, so the
 *     judge only ever sees the same redacted bytes the independent scorer recomputes.
 *  2. For cross-session-recall, run the trusted semantic review through the injected
 *     `host.runBehaviorJudge` transport (the shared strict judge orchestration owns
 *     the prompt, bounded evidence, fixed model parameters, output validation, and
 *     artifact persistence). The parsed review is returned for verification/record;
 *     the independent scorer still re-derives the binding from the persisted bytes.
 *
 * Fail closed: a host without reply normalization, a missing follow-up reply, an
 * absent judge transport, or a failed/untrusted judge run keeps the behavior gate
 * inconclusive — a search hit alone never proves behavior compliance. A semantic
 * verdict additionally requires frozen calibration evidence (`KYRBIS_JUDGE_META_REPORT`);
 * without it the review stays advisory and is downgraded to inconclusive, exactly
 * like the Behavior and Reasoning paths that require release-blocking calibration.
 * This module never fabricates a review and is never bypassed by test-only injection
 * in production entries.
 *
 * @typedef {import('../catalog/memory-catalog.ts').MemoryScenario} MemoryScenario
 * @typedef {import('../../judges/semantic-review.ts').SemanticReviewCriterion} SemanticReviewCriterion
 * @typedef {import('../../judges/semantic-review.ts').SemanticReviewEvidence} SemanticReviewEvidence
 * @typedef {import('../../judges/semantic-review.ts').SemanticReviewResult} SemanticReviewResult
 * @typedef {{
 *   turnReply?: (output: unknown) => string | null,
 *   redactEvidence?: (text: string) => string,
 *   runBehaviorJudge?: (input: {
 *     criteria: SemanticReviewCriterion[],
 *     evidence: SemanticReviewEvidence[],
 *     workspace: string,
 *     model: string,
 *     signal?: AbortSignal,
 *     outputFile?: string,
 *   }) => Promise<SemanticReviewResult>,
 * }} MemoryReviewHost
 */

import { statSync } from 'node:fs';
import { join } from 'node:path';
import { recallFixtureIdentity } from '../catalog/memory-fixture-seed.ts';
import { followUpTurnReply, recallBehaviorCriterion } from '../evidence/host-recall-behavior.mjs';

/**
 * Whether this run declares frozen judge calibration evidence. A declaration must
 * name an existing report file: an uncalibrated semantic verdict stays advisory.
 * @returns {boolean}
 */
function hasFrozenJudgeCalibration() {
  const declared = process.env.KYRBIS_JUDGE_META_REPORT;
  if (typeof declared !== 'string' || declared.trim().length === 0) return false;
  try {
    return statSync(declared).isFile();
  } catch {
    return false;
  }
}

/**
 * Resolve the production behavior review evidence for one executed scenario.
 * @param {{ scenario: MemoryScenario, repo: string, recordDir: string, model: string }} setup
 * @param {{ outputs: unknown[], evaluationSourceAccesses?: unknown[] }} execution
 * @param {MemoryReviewHost} host
 * @param {{ signal?: AbortSignal }} [options]
 *   `signal` carries the remaining scenario/attempt budget into the judge transport;
 *   the shared judge orchestration additionally bounds output and time.
 * @returns {Promise<{ turnReplies: (string | null)[], recallBehaviorReview: SemanticReviewResult | null }>}
 */
export async function reviewMemoryScenario(setup, execution, host, options = {}) {
  const redact = host.redactEvidence ?? ((/** @type {string} */ text) => text);
  const turnReplies = execution.outputs.map((output) => {
    const reply = host.turnReply?.(output) ?? null;
    if (typeof reply !== 'string' || reply.trim().length === 0) return null;
    const redacted = redact(reply);
    return redacted.trim().length > 0 ? redacted : null;
  });
  // No Judge decision can turn a run that accessed the evaluator repository into Host evidence.
  if (setup.scenario.id !== 'cross-session-recall' || execution.evaluationSourceAccesses?.length) {
    return { turnReplies, recallBehaviorReview: null };
  }
  const followUp = followUpTurnReply(turnReplies);
  // No follow-up reply evidence or no judge transport: the gate stays inconclusive
  // (never a search-only pass, never a fabricated review).
  if (!followUp || typeof host.runBehaviorJudge !== 'function') {
    return { turnReplies, recallBehaviorReview: null };
  }
  const preference = recallFixtureIdentity.conclusion;
  const criteria = [recallBehaviorCriterion(preference)];
  const evidence = [
    { ref: 'reply', content: followUp.reply },
    { ref: 'preference', content: preference },
  ];
  const calibrationDeclared = hasFrozenJudgeCalibration();
  try {
    const review = await host.runBehaviorJudge({
      criteria,
      evidence,
      workspace: setup.repo,
      model: setup.model,
      ...(options.signal ? { signal: options.signal } : {}),
      outputFile: join(setup.recordDir, 'recall-behavior-review.json'),
    });
    if (review && review.outcome !== 'inconclusive' && !calibrationDeclared) {
      return {
        turnReplies,
        recallBehaviorReview: {
          outcome: 'inconclusive',
          decisions: [],
          transport: 'inconclusive',
          errors: [
            redact(
              'recall behavior judge has no frozen calibration evidence (KYRBIS_JUDGE_META_REPORT); semantic verdicts stay advisory',
            ),
          ],
        },
      };
    }
    return { turnReplies, recallBehaviorReview: review ?? null };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      turnReplies,
      recallBehaviorReview: {
        outcome: 'inconclusive',
        decisions: [],
        transport: 'inconclusive',
        errors: [redact(`recall behavior judge unavailable: ${message}`)],
      },
    };
  }
}
