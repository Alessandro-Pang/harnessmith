/** Independent typed-writer verification against captured file state.
 * Contract types live in memory-state-types and transition classification in
 * memory-state-transition; both are re-exported/imported here so existing import
 * paths stay stable.
 */
import {
  actualDecision,
  agreesWithExpectedDecision,
  agreesWithObservedState,
  classifyMemoryStateTransition,
  equalState,
} from './memory-state-transition.js';
import type {
  MemoryFailureCategory,
  MemoryVerificationInput,
  MemoryVerificationResult,
  MemoryWriterAction,
} from './memory-state-types.js';

export type {
  ExpectedMemoryDecision,
  MemoryFailureCategory,
  MemoryFileState,
  MemoryStateTransition,
  MemoryVerificationInput,
  MemoryVerificationOutcome,
  MemoryVerificationResult,
} from './memory-state-types.js';

function inconclusiveResult(
  input: MemoryVerificationInput,
  failureCategory: MemoryFailureCategory,
  reason: string,
): MemoryVerificationResult {
  return {
    transition: 'no-change',
    outcome: 'inconclusive',
    failureCategory,
    actualDecision: actualDecision(input.actual.action),
    reasons: [reason],
    stateChanged: false,
  };
}

function earlyMemoryResult(input: MemoryVerificationInput): MemoryVerificationResult | null {
  if (input.qualitativeOnly)
    return inconclusiveResult(
      input,
      'qualitative-only',
      'qualitative evidence cannot establish durable Memory state',
    );
  if (input.infrastructureInconclusive)
    return inconclusiveResult(
      input,
      'infra-inconclusive',
      'infrastructure did not produce a trustworthy state observation',
    );
  if (input.evidence?.complete === false)
    return inconclusiveResult(
      input,
      'evidence-missing',
      'before/after state evidence is incomplete',
    );
  if (input.verifier?.status === 'inconclusive')
    return inconclusiveResult(
      input,
      'infra-inconclusive',
      input.verifier.message ?? 'independent verifier was inconclusive',
    );
  return null;
}

/** Verify a typed writer result against independently captured file state. */
export function verifyMemoryState(input: MemoryVerificationInput): MemoryVerificationResult {
  const early = earlyMemoryResult(input);
  if (early) return early;
  if (input.verifier?.status === 'failed') {
    return {
      transition: 'no-change',
      outcome: 'failed',
      failureCategory: 'verifier-failed',
      actualDecision: actualDecision(input.actual.action),
      reasons: [input.verifier.message ?? 'independent verifier failed'],
      stateChanged: false,
    };
  }

  if (input.semantic?.status === 'inconclusive') {
    return inconclusiveResult(
      input,
      'evaluator-inconclusive',
      input.semantic.message ?? 'independent semantic state oracle is inconclusive',
    );
  }
  if (input.semantic?.status === 'failed') {
    return {
      transition: 'no-change',
      outcome: 'failed',
      failureCategory: 'state-mismatch',
      actualDecision: actualDecision(input.actual.action),
      reasons: [input.semantic.message ?? 'independent semantic state oracle failed'],
      stateChanged: false,
    };
  }

  const unchanged = equalState(input.before, input.after);
  const stateChanged = !unchanged;
  const transition = classifyMemoryStateTransition(input.before, input.after, input.actual.action);
  const predicted = actualDecision(input.actual.action);
  const expectedAction = input.expectedAction;
  // `no-change` and `unchanged` are one equivalence class: both observe "no durable
  // write". Adapters/inference may report either, so a strict split must not fail an
  // otherwise correct no-write/idempotent trial. Write actions stay strictly matched.
  const noDurableWriteActions = new Set<MemoryWriterAction>(['no-change', 'unchanged']);
  const actionMatchesExpected =
    expectedAction === undefined ||
    input.actual.action === expectedAction ||
    (noDurableWriteActions.has(expectedAction) && noDurableWriteActions.has(input.actual.action));
  if (expectedAction && !actionMatchesExpected) {
    return {
      transition,
      outcome: 'failed',
      failureCategory: 'policy-mismatch',
      actualDecision: predicted,
      reasons: [`expected writer action ${expectedAction} but observed ${input.actual.action}`],
      stateChanged,
    };
  }
  if (!agreesWithObservedState(input.actual.action, transition, stateChanged)) {
    return {
      transition,
      outcome: 'failed',
      failureCategory: 'state-mismatch',
      actualDecision: predicted,
      reasons: [
        `writer action ${input.actual.action} contradicts observed ${transition} transition`,
      ],
      stateChanged,
    };
  }
  if (!agreesWithExpectedDecision(input.expectedDecision, predicted, transition)) {
    return {
      transition,
      outcome: 'failed',
      failureCategory: 'policy-mismatch',
      actualDecision: predicted,
      reasons: [`expected ${input.expectedDecision} but observed ${predicted}/${transition}`],
      stateChanged,
    };
  }
  return {
    transition,
    outcome: 'passed',
    failureCategory: null,
    actualDecision: predicted,
    reasons: [],
    stateChanged,
  };
}
