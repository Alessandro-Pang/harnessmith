import type {
  SemanticReviewCriterion,
  SemanticReviewEvidence,
  SemanticReviewResult,
} from '../../judges/semantic-review.js';
import type { MemoryScenario } from '../catalog/memory-catalog.js';

/** Host binding consumed by the production recall behavior review. */
export interface MemoryReviewHost {
  turnReply?: (output: unknown) => string | null;
  redactEvidence?: (text: string) => string;
  runBehaviorJudge?: (input: {
    criteria: SemanticReviewCriterion[];
    evidence: SemanticReviewEvidence[];
    workspace: string;
    model: string;
    signal?: AbortSignal;
    outputFile?: string;
  }) => Promise<SemanticReviewResult>;
}

/** Resolved production review evidence: redacted per-turn replies + parsed judge review. */
export interface MemoryScenarioReview {
  turnReplies: (string | null)[];
  recallBehaviorReview: SemanticReviewResult | null;
}

/**
 * Normalize/redact final replies and run the trusted recall behavior judge through
 * the injected host transport. A missing reply/judge or a failed judge run keeps the
 * behavior gate inconclusive; this never fabricates a review.
 */
export function reviewMemoryScenario(
  setup: { scenario: MemoryScenario; repo: string; recordDir: string; model: string },
  execution: { outputs: unknown[] },
  host: MemoryReviewHost,
  options?: { signal?: AbortSignal },
): Promise<MemoryScenarioReview>;
