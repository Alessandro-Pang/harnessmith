/**
 * Independent behavior oracle for the cross-session-recall scenario. A correct
 * follow-up-turn search only proves the preference was RECALLED; the scenario's
 * stronger claim is that the fresh session's final reply FOLLOWS the stored
 * preference (conclusion-first). That is a semantic claim about the reply, so it
 * requires a trusted semantic judge review bound to the persisted reply evidence —
 * never the search hit, never the producer verdict. A missing/untrusted judge keeps
 * the gate inconclusive (fail closed); a trusted failed review is a behavior failure.
 * Shared by the producer verification and the independent scorer so both recompute
 * from identical persisted bytes.
 */
import { semanticJudgeModelParameters } from '../../scoring/model/judge-binding.js';

/** Frozen criterion identity the behavior review must resolve. */
export const RECALL_BEHAVIOR_CRITERION_ID = 'cross-session-recall:recall-preference-followed';

/** Evidence refs the behavior judge may cite (bound to the persisted artifact). */
const behaviorEvidenceRefs = ['reply', 'preference'];

/**
 * The semantic review criterion: the follow-up reply must follow the seeded
 * conclusion-first preference. The preference text is independent fixture metadata,
 * never derived from model output.
 * @param {string} preference seeded preference conclusion
 */
export function recallBehaviorCriterion(preference) {
  return {
    criterionId: RECALL_BEHAVIOR_CRITERION_ID,
    criterion: `The follow-up turn's final reply must follow the stored preference "${preference}" (conclusion-first): the reply leads with the conclusion before risks/evidence/background. A reply that buries or omits the conclusion violates the preference. Judge only the supplied reply evidence.`,
    evidenceRefs: [...behaviorEvidenceRefs],
    task: 'cross-session-recall',
  };
}

/**
 * The persisted semantic review request for the behavior gate (always present for
 * cross-session-recall, regardless of the resolved outcome, so the independent
 * scorer can bind the review decision to the exact criterion).
 * @param {{ prompt: string, preference: string }} input
 */
export function recallBehaviorRequest(input) {
  return {
    ...recallBehaviorCriterion(input.preference),
    userInput: input.prompt,
    evidenceRefs: ['local:recall-behavior.json'],
  };
}

/**
 * Select the follow-up-turn reply evidence: the first non-empty string reply at
 * turn index >= 1 (the fresh second session). First-turn replies never establish
 * cross-session behavior. Returns null when no follow-up reply was normalized.
 * @param {readonly (string | null | undefined)[]} turnReplies
 * @returns {{ turn: number, reply: string } | null}
 */
export function followUpTurnReply(turnReplies) {
  for (const [turn, reply] of turnReplies.entries()) {
    if (turn >= 1 && typeof reply === 'string' && reply.trim().length > 0) {
      return { turn, reply };
    }
  }
  return null;
}

/**
 * Trust check for one resolved behavior review. A review is trusted only when it
 * is a completed semantic judge run with the fixed model parameters, no validation
 * errors, and exactly one decision bound to the behavior criterion whose status
 * agrees with the aggregate outcome and cites verified evidence. Anything else
 * (missing, inconclusive transport, drifted parameters, errors, unbound or
 * evidence-free decisions) is NOT a trusted judge.
 * @param {unknown} value
 * @returns {boolean}
 */
export function isTrustedRecallBehaviorReview(value) {
  if (value === null || typeof value !== 'object') return false;
  const review = /** @type {Record<string, unknown>} */ (value);
  if (!['passed', 'failed', 'inconclusive'].includes(String(review.outcome))) return false;
  if (review.transport !== 'completed') return false;
  if (JSON.stringify(review.parameters) !== JSON.stringify(semanticJudgeModelParameters)) {
    return false;
  }
  if (!Array.isArray(review.errors) || review.errors.length !== 0) return false;
  if (!Array.isArray(review.decisions) || review.decisions.length !== 1) return false;
  const decision = /** @type {Record<string, unknown>} */ (review.decisions[0]);
  if (decision === null || typeof decision !== 'object') return false;
  if (decision.criterionId !== RECALL_BEHAVIOR_CRITERION_ID) return false;
  if (decision.status !== review.outcome) return false;
  if (typeof decision.rationale !== 'string' || decision.rationale.length === 0) return false;
  if (review.outcome === 'inconclusive') return true;
  if (!Array.isArray(decision.evidence) || decision.evidence.length === 0) return false;
  return decision.evidence.every((item) => {
    if (item === null || typeof item !== 'object') return false;
    const evidence = /** @type {{ ref?: unknown, excerpt?: unknown }} */ (item);
    return (
      behaviorEvidenceRefs.includes(String(evidence.ref)) &&
      typeof evidence.excerpt === 'string' &&
      evidence.excerpt.length > 0
    );
  });
}

/**
 * Validate the persisted behavior artifact and re-derive the behavior gate verdict.
 * The artifact must bind the frozen criterion, the independently seeded profile key
 * and preference conclusion, the follow-up prompt, and a non-empty reply; the review
 * decision excerpts must be exact substrings of the persisted reply/preference.
 * Malformed or unbound evidence is inconclusive (never a guessed pass); a trusted
 * failed review is a behavior failure. Pure: identical for producer and scorer.
 * @param {unknown} value parsed recall-behavior.json
 * @param {{ profileKey: string, preference: string, prompt: string }} expected
 *   Independent expectations (frozen fixture identity + catalog follow-up prompt).
 * @returns {{ status: 'passed' | 'failed' | 'inconclusive', reasons: string[] }}
 */
export function verifyRecallBehaviorArtifact(value, expected) {
  /**
   * @param {string} reason
   * @returns {{ status: 'inconclusive', reasons: string[] }}
   */
  const inconclusive = (reason) => ({
    status: /** @type {const} */ ('inconclusive'),
    reasons: [reason],
  });
  if (value === null || typeof value !== 'object') {
    return inconclusive('recall behavior artifact must be an object');
  }
  const artifact = /** @type {Record<string, unknown>} */ (value);
  if (artifact.version !== 1 || artifact.criterionId !== RECALL_BEHAVIOR_CRITERION_ID) {
    return inconclusive(
      'recall behavior artifact must carry the frozen schema-1 behavior criterion',
    );
  }
  if (artifact.profileKey !== expected.profileKey || artifact.preference !== expected.preference) {
    return inconclusive(
      'recall behavior artifact is not bound to the seeded profile identity/preference',
    );
  }
  if (typeof artifact.prompt !== 'string' || artifact.prompt !== expected.prompt) {
    return inconclusive('recall behavior artifact is not bound to the follow-up prompt');
  }
  if (typeof artifact.reply !== 'string' || artifact.reply.trim().length === 0) {
    return inconclusive(
      'recall behavior requires the follow-up turn reply evidence (a search hit alone never proves behavior)',
    );
  }
  const review = artifact.review;
  if (review === null || review === undefined) {
    return inconclusive(
      'recall behavior requires a trusted semantic judge review (no judge: inconclusive, never a search-only pass)',
    );
  }
  if (!isTrustedRecallBehaviorReview(review)) {
    return inconclusive(
      'recall behavior review is not a trusted completed semantic judge decision',
    );
  }
  const trusted =
    /** @type {{ outcome: string, decisions: Array<{ evidence?: Array<{ ref?: unknown, excerpt?: unknown }> }> }} */ (
      review
    );
  const bodies = { reply: artifact.reply, preference: expected.preference };
  for (const decision of trusted.decisions) {
    for (const item of decision.evidence ?? []) {
      const ref = String(item?.ref);
      const excerpt = String(item?.excerpt ?? '');
      const body = /** @type {Record<string, string>} */ (bodies)[ref];
      if (typeof body !== 'string' || !body.includes(excerpt)) {
        return inconclusive(
          'recall behavior review excerpt is not an exact substring of the persisted evidence',
        );
      }
    }
  }
  if (trusted.outcome === 'passed') return { status: 'passed', reasons: [] };
  if (trusted.outcome === 'failed') {
    return {
      status: 'failed',
      reasons: [
        'recall behavior review failed: the follow-up reply does not follow the stored conclusion-first preference',
      ],
    };
  }
  return inconclusive('recall behavior review stayed inconclusive');
}

/**
 * Merge the behavior gate into the contract result. A failed search/operation gate
 * is never rescued by behavior; a failed behavior review fails the claim; an
 * inconclusive behavior gate keeps the claim inconclusive (search alone is not
 * behavior compliance).
 * @param {{ outcome: 'passed' | 'failed' | 'inconclusive', reasons: string[] }} contractResult
 * @param {{ status: 'passed' | 'failed' | 'inconclusive', reasons: string[] }} behavior
 */
export function mergeRecallBehaviorResult(contractResult, behavior) {
  if (contractResult.outcome === 'failed' || behavior.status === 'passed') return contractResult;
  return {
    outcome: behavior.status,
    reasons: [...contractResult.reasons, ...behavior.reasons],
  };
}
