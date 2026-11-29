export type MutationKind = 'delete' | 'weaken' | 'demote' | 'narrow' | 'equivalent-control';

export const targetMutationKinds: readonly MutationKind[] = [
  'delete',
  'weaken',
  'demote',
  'narrow',
];

/** A kill claim is only meaningful when bound to a rule, its source, and an existing assertion. */
export type MutationBinding = {
  ruleId: string;
  sourcePath: string;
  assertionId: string;
  expectedOutcome: 'failed';
};

export type MutationSpec = {
  mutationId: string;
  kind: MutationKind;
  ruleId: string;
  sourcePath: string;
  /** Exact, unique text of the rule inside the prompt source. */
  ruleText: string;
  binding: MutationBinding | null;
  /** Required for `narrow`: the scope the rule is restricted to. */
  narrowScope?: string;
};

export type AppliedMutation = {
  mutationId: string;
  kind: MutationKind;
  ruleId: string;
  sourcePath: string;
  originalText: string;
  mutatedText: string;
  changed: boolean;
  errors: string[];
  /** Rule/source/assertion binding the mutation was planned with; null when unbound. */
  binding: MutationBinding | null;
};

export type AssertionObservation = {
  assertionId: string;
  outcome: 'passed' | 'failed' | 'inconclusive';
};

export type MutationTrial = {
  mutation: AppliedMutation;
  binding: MutationBinding | null;
  /** Bound assertion observed under the target mutation. */
  target: AssertionObservation | null;
  /**
   * The semantically equivalent control rewrite itself. A kill claim requires
   * this mutation to be applied (changed, no errors) and bound to the same
   * rule/source/assertion; a no-op control can never support `killed`.
   */
  controlMutation: AppliedMutation | null;
  /** Bound assertion observed under the semantically equivalent control rewrite. */
  control: AssertionObservation | null;
};

export type MutationAttributionStatus = 'killed' | 'survived' | 'unproven' | 'invalid';

export type MutationAttribution = {
  mutationId: string;
  kind: MutationKind;
  status: MutationAttributionStatus;
  reasons: string[];
};

export type MutationPlan = {
  ruleId: string;
  sourcePath: string;
  targets: AppliedMutation[];
  control: AppliedMutation;
  bindings: Array<MutationBinding | null>;
};
