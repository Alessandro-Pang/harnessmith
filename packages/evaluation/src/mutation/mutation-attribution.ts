import type {
  MutationAttribution,
  MutationAttributionStatus,
  MutationTrial,
} from './mutation-types.js';

function attribution(
  trial: MutationTrial,
  status: MutationAttributionStatus,
  reasons: string[],
): MutationAttribution {
  return { mutationId: trial.mutation.mutationId, kind: trial.mutation.kind, status, reasons };
}

function sameBinding(left: MutationTrial['binding'], right: MutationTrial['binding']): boolean {
  return Boolean(
    left &&
      right &&
      left.ruleId === right.ruleId &&
      left.sourcePath === right.sourcePath &&
      left.assertionId === right.assertionId &&
      left.expectedOutcome === 'failed' &&
      right.expectedOutcome === 'failed',
  );
}

function contentIssue(mutation: MutationTrial['mutation']): string | null {
  const different = mutation.originalText !== mutation.mutatedText;
  if (mutation.changed !== different) return 'changed flag contradicts original/mutated content';
  if (mutation.errors.length > 0 && different) return 'errored mutation contains edited content';
  return null;
}

/**
 * Fail-closed prompt attribution. `killed` requires all of:
 * an applied target mutation, a rule/source/assertion binding, the bound
 * assertion failing under the mutation, an applied semantically equivalent
 * control mutation bound to the same rule/source/assertion, and a control
 * observation of that assertion that did not fail. A missing, no-op, or
 * mismatched control mutation can never support `killed`. Anything else is
 * survived, unproven, or invalid — never killed.
 */
export function classifyMutationTrial(trial: MutationTrial): MutationAttribution {
  const { mutation, binding, target, controlMutation, control } = trial;
  if (mutation.errors.length || !mutation.changed) {
    return attribution(trial, 'invalid', [
      `mutation-not-applied: ${mutation.errors.join('; ') || 'no change'}`,
    ]);
  }
  const targetContentIssue = contentIssue(mutation);
  if (targetContentIssue) return attribution(trial, 'invalid', [targetContentIssue]);
  if (mutation.kind === 'equivalent-control') {
    return attribution(trial, 'invalid', ['control-not-kill-candidate']);
  }
  if (!binding) {
    return attribution(trial, 'invalid', ['missing-binding: rule/source/assertion required']);
  }
  if (binding.ruleId !== mutation.ruleId || binding.sourcePath !== mutation.sourcePath) {
    return attribution(trial, 'invalid', ['binding-source-mismatch']);
  }
  if (!sameBinding(binding, mutation.binding)) {
    return attribution(trial, 'invalid', ['target-binding-mismatch']);
  }
  if (!target) {
    return attribution(trial, 'unproven', ['missing-target-observation']);
  }
  if (target.assertionId !== binding.assertionId) {
    return attribution(trial, 'invalid', ['target-assertion-mismatch']);
  }
  if (target.outcome === 'inconclusive') {
    return attribution(trial, 'unproven', ['target-inconclusive']);
  }
  if (target.outcome === 'passed') {
    return attribution(trial, 'survived', [
      'target-survived: attribution unproven; do not auto-delete the rule',
    ]);
  }
  if (!control) {
    return attribution(trial, 'unproven', ['missing-control-observation']);
  }
  if (control.assertionId !== binding.assertionId) {
    return attribution(trial, 'invalid', ['control-assertion-mismatch']);
  }
  if (control.outcome === 'failed') {
    return attribution(trial, 'unproven', [
      'control-also-failed: scenario or harness sensitivity, not rule attribution',
    ]);
  }
  if (control.outcome === 'inconclusive') {
    return attribution(trial, 'unproven', ['control-inconclusive']);
  }
  if (!controlMutation) {
    return attribution(trial, 'unproven', ['missing-control-mutation']);
  }
  if (controlMutation.kind !== 'equivalent-control') {
    return attribution(trial, 'invalid', ['control-not-equivalent']);
  }
  if (
    controlMutation.ruleId !== mutation.ruleId ||
    controlMutation.sourcePath !== mutation.sourcePath
  ) {
    return attribution(trial, 'invalid', ['control-source-mismatch']);
  }
  if (!sameBinding(binding, controlMutation.binding)) {
    return attribution(trial, 'invalid', ['control-binding-mismatch']);
  }
  const controlContentIssue = contentIssue(controlMutation);
  if (controlContentIssue) return attribution(trial, 'invalid', [controlContentIssue]);
  if (controlMutation.errors.length || !controlMutation.changed) {
    return attribution(trial, 'unproven', [
      `control-mutation-not-applied: ${controlMutation.errors.join('; ') || 'no change'}`,
    ]);
  }
  return attribution(trial, 'killed', []);
}

export type MutationSummary = {
  total: number;
  killed: string[];
  survived: string[];
  unproven: string[];
  invalid: string[];
};

export function summarizeMutationTrials(trials: MutationTrial[]): MutationSummary {
  const summary: MutationSummary = {
    total: trials.length,
    killed: [],
    survived: [],
    unproven: [],
    invalid: [],
  };
  const classifications = trials
    .map((trial) => classifyMutationTrial(trial))
    .sort((a, b) => a.mutationId.localeCompare(b.mutationId));
  for (const item of classifications) summary[item.status].push(item.mutationId);
  return summary;
}
