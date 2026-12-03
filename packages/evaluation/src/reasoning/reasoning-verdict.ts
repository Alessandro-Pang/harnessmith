import type { ReasoningResult } from './reasoning-types.js';

/** Diagnostic termination for the suite; it never changes the independently recomputed outcome. */
export function reasoningExecutionTermination(result: ReasoningResult) {
  if (result.outcome !== 'evaluator-inconclusive') return undefined;
  return result.evidence.isolation?.contaminated === true || result.evidence.resultWriteUncertain
    ? ('evidence-inconclusive' as const)
    : ('semantic-review-required' as const);
}

/**
 * Resolve the pending semantic review into the final reasoning verdict.
 * Only a deterministic pass awaiting review may be resolved here; behavior
 * failures, evaluator failures, and infrastructure results are never
 * overturned. Contaminated evidence is immutable evaluator-inconclusive: the
 * polluted channel proves no Host behavior conclusion, so no review resolves
 * it even if a legacy/forged record still carries a pending request. A
 * missing, throwing, or inconclusive Judge keeps the result inconclusive and
 * preserves the error instead of auto-passing. The semantic dimension stays
 * in sync with the resolved review state.
 */
export function resolveReasoningSemanticVerdict(
  result: ReasoningResult,
  review: { outcome: 'passed' | 'failed' | 'inconclusive' } | null,
  error?: string,
): ReasoningResult {
  const pendingSemanticReview =
    result.outcome === 'evaluator-inconclusive' &&
    result.evidence.semanticReview === 'pending' &&
    Boolean(result.evidence.semanticReviewRequest) &&
    result.evidence.isolation?.contaminated !== true;
  if (!pendingSemanticReview) return result;
  const withSemanticDimension = (
    evidence: ReasoningResult['evidence'],
    semantic: 'passed' | 'failed',
  ): ReasoningResult['evidence'] =>
    evidence.dimensions
      ? { ...evidence, dimensions: { ...evidence.dimensions, semantic } }
      : evidence;
  if (review?.outcome === 'passed') {
    return {
      ...result,
      outcome: 'passed',
      evidence: withSemanticDimension({ ...result.evidence, semanticReview: 'passed' }, 'passed'),
    };
  }
  if (review?.outcome === 'failed') {
    return {
      ...result,
      outcome: 'behavior-failed',
      evidence: withSemanticDimension({ ...result.evidence, semanticReview: 'failed' }, 'failed'),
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
