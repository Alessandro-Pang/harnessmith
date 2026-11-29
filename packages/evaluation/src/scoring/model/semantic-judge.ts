import {
  buildSemanticJudgePrompt,
  parseAgentJson,
  type SemanticReviewCriterion,
  type SemanticReviewDecision,
  type SemanticReviewEvidence,
  validateSemanticJudgeOutput,
} from '../../judges/semantic-review.js';

export type JudgeOutcome = 'passed' | 'failed' | 'inconclusive';

export type JudgeVerdict = {
  outcome: JudgeOutcome;
  decisions: SemanticReviewDecision[];
  errors: string[];
};

/**
 * Aggregate a parsed judge output with the exact strict semantics of
 * `finishSemanticReview` in judges/judge-run.ts: any validation error
 * forces inconclusive; otherwise any failed decision fails, all-passed passes,
 * and anything else stays inconclusive. No relaxed path is introduced.
 */
export function verdictFromJudgeOutput(
  value: unknown,
  criteria: SemanticReviewCriterion[],
  evidence: SemanticReviewEvidence[],
): JudgeVerdict {
  const validated = validateSemanticJudgeOutput(value, criteria, evidence);
  const errors = [...validated.errors];
  const outcome: JudgeOutcome = errors.length
    ? 'inconclusive'
    : validated.decisions.some((item) => item.status === 'failed')
      ? 'failed'
      : validated.decisions.every((item) => item.status === 'passed')
        ? 'passed'
        : 'inconclusive';
  return { outcome, decisions: validated.decisions, errors };
}

/**
 * Transport returns raw host stdout in the same JSONL event shape that
 * `parseAgentJson` consumes. Tests inject deterministic stubs; production
 * callers wire the bounded, read-only codex transport. No model is called here.
 */
export type JudgeTransport = (prompt: string) => Promise<string>;

export async function runSemanticJudge(options: {
  criteria: SemanticReviewCriterion[];
  evidence: SemanticReviewEvidence[];
  transport: JudgeTransport;
}): Promise<JudgeVerdict> {
  const prompt = buildSemanticJudgePrompt(options.criteria, options.evidence);
  let stdout: string;
  try {
    stdout = await options.transport(prompt);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      outcome: 'inconclusive',
      decisions: [],
      errors: [`semantic judge transport: ${message}`],
    };
  }
  return verdictFromJudgeOutput(parseAgentJson(stdout), options.criteria, options.evidence);
}

/** Wrap a plain judge JSON object into the host JSONL event shape parseAgentJson expects. */
export function judgeOutputEvents(value: unknown): string {
  return `${JSON.stringify({
    type: 'item.completed',
    item: { type: 'agent_message', text: JSON.stringify(value) },
  })}\n`;
}
