import type { HostEvalAttemptResult } from '../../planning/eval-runner.js';

/**
 * Map the shared record outcome onto the runner's attempt classification. An inconclusive
 * case keeps `evidence-inconclusive` when the record says no Judge can resolve it.
 */
export function classifyOpenCodeAttempt(
  outcome: string,
  hostEvaluatorFailed: boolean,
  termination?: string,
): HostEvalAttemptResult {
  if (
    hostEvaluatorFailed ||
    !['passed', 'behavior-failed', 'evaluator-inconclusive', 'infra-inconclusive'].includes(outcome)
  ) {
    return { outcome: 'evaluator-failed', termination: 'evaluator-failure' };
  }
  if (outcome === 'passed' || outcome === 'behavior-failed') {
    return { outcome, termination: 'completed' };
  }
  if (outcome === 'infra-inconclusive') {
    return { outcome, termination: 'transport-failure' };
  }
  return {
    outcome: 'evaluator-inconclusive',
    termination:
      termination === 'evidence-inconclusive'
        ? 'evidence-inconclusive'
        : 'semantic-review-required',
  };
}
