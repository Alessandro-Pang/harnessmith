import type { ReasoningResult } from './eval-codex-reasoning-types.js';

/**
 * Resolve the pending semantic review into the final reasoning verdict.
 * Only a deterministic pass awaiting review may be resolved here; behavior
 * failures, evaluator failures, and infrastructure results are never
 * overturned. A missing, throwing, or inconclusive Judge keeps the result
 * inconclusive and preserves the error instead of auto-passing.
 */
export function resolveReasoningSemanticVerdict(
  result: ReasoningResult,
  review: { outcome: 'passed' | 'failed' | 'inconclusive' } | null,
  error?: string,
): ReasoningResult {
  const pendingSemanticReview =
    result.outcome === 'evaluator-inconclusive' &&
    result.evidence.semanticReview === 'pending' &&
    Boolean(result.evidence.semanticReviewRequest);
  if (!pendingSemanticReview) return result;
  if (review?.outcome === 'passed') {
    return {
      ...result,
      outcome: 'passed',
      evidence: { ...result.evidence, semanticReview: 'passed' },
    };
  }
  if (review?.outcome === 'failed') {
    return {
      ...result,
      outcome: 'behavior-failed',
      evidence: { ...result.evidence, semanticReview: 'failed' },
    };
  }
  return {
    ...result,
    outcome: 'evaluator-inconclusive',
    evidence: {
      ...result.evidence,
      semanticReview: 'pending',
      ...(error ? { semanticReviewError: error } : {}),
    },
  };
}
