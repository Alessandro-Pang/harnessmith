import type { ValueOutcome, ValueReasonCode } from '../contract/value-contract-types.js';
import { VALUE_OUTCOMES, VALUE_REASON_CODES } from '../contract/value-contract-types.js';

export function isValueOutcome(value: unknown): value is ValueOutcome {
  return typeof value === 'string' && (VALUE_OUTCOMES as readonly string[]).includes(value);
}

function isValueReasonCode(value: unknown): value is ValueReasonCode {
  return typeof value === 'string' && (VALUE_REASON_CODES as readonly string[]).includes(value);
}

/** Only these two outcomes are product behavior; everything else is instrument/infra evidence. */
export function isProductOutcome(outcome: ValueOutcome): boolean {
  return outcome === 'passed' || outcome === 'behavior-failed';
}

export interface ProductSuccessSummary {
  passed: number;
  behaviorFailed: number;
  denominator: number;
  /** null when no product outcome exists; an empty denominator is never a 100% pass. */
  successRate: number | null;
}

export function productSuccessSummary(outcomes: readonly ValueOutcome[]): ProductSuccessSummary {
  const passed = outcomes.filter((outcome) => outcome === 'passed').length;
  const behaviorFailed = outcomes.filter((outcome) => outcome === 'behavior-failed').length;
  const denominator = passed + behaviorFailed;
  return {
    passed,
    behaviorFailed,
    denominator,
    successRate: denominator === 0 ? null : passed / denominator,
  };
}

export type ValueTermination =
  | 'completed'
  | 'transport-failure'
  | 'evaluator-failure'
  | 'semantic-review-required'
  | 'evidence-inconclusive'
  | 'circuit-open'
  | 'scenario-budget-exhausted'
  | 'matrix-budget-exhausted'
  | 'not-attempted';

/** Map the shared bounded-runner result onto the seven value outcomes without upgrading infra. */
export function outcomeFromRunner(
  outcome: string,
  termination: string,
): { outcome: ValueOutcome; reasonCode: ValueReasonCode | null } {
  if (outcome === 'passed' || outcome === 'behavior-failed') {
    return { outcome, reasonCode: null };
  }
  if (outcome === 'infra-blocked') {
    return { outcome: 'infra-blocked', reasonCode: 'transport-unavailable' };
  }
  if (outcome === 'infra-inconclusive') {
    const reasonCode =
      termination === 'scenario-budget-exhausted' || termination === 'matrix-budget-exhausted'
        ? 'budget-exhausted'
        : 'transport-unavailable';
    return { outcome: 'infra-inconclusive', reasonCode };
  }
  if (outcome === 'evaluator-inconclusive') {
    return { outcome: 'evaluator-inconclusive', reasonCode: 'oracle-missing' };
  }
  return { outcome: 'evaluator-failed', reasonCode: 'oracle-missing' };
}

/** Outcome for trials that never ran because the real Host or credentials are unavailable. */
export function notMeasuredOutcome(reasonCode: ValueReasonCode): {
  outcome: ValueOutcome;
  reasonCode: ValueReasonCode;
} {
  if (reasonCode !== 'transport-unavailable' && reasonCode !== 'host-auth-missing') {
    throw new Error(`not-measured requires a host availability reason, received ${reasonCode}`);
  }
  return { outcome: 'not-measured', reasonCode };
}

export function assertOutcomeReason(
  outcome: ValueOutcome,
  reasonCode: ValueReasonCode | null,
): void {
  if (isProductOutcome(outcome)) {
    if (reasonCode !== null)
      throw new Error(`Product outcome ${outcome} must not carry a reasonCode`);
    return;
  }
  if (reasonCode === null || !isValueReasonCode(reasonCode)) {
    throw new Error(`Non-product outcome ${outcome} requires a valid inconclusive reasonCode`);
  }
}
