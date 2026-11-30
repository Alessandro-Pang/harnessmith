import { strict as assert } from 'node:assert';
import { test } from 'vitest';
import {
  classifyMutationTrial,
  summarizeMutationTrials,
} from '../../mutation/mutation-attribution.js';
import { applyMutation, planRuleMutations } from '../../mutation/mutation-engine.js';
import type {
  AppliedMutation,
  AssertionObservation,
  MutationBinding,
  MutationSpec,
  MutationTrial,
} from '../../mutation/mutation-types.js';

const ruleId = 'evidence-before-report';
const sourcePath = 'template/entry/AGENTS.md';
const ruleText = 'The agent must verify evidence before reporting a result.';
const sourceText = `# Entry\n\n${ruleText}\n\nOther guidance stays unchanged.\n`;
const assertionId = 'assert-evidence-checked';

function specFor(kind: MutationSpec['kind'], overrides: Partial<MutationSpec> = {}): MutationSpec {
  return {
    mutationId: `${ruleId}-${kind}`,
    kind,
    ruleId,
    sourcePath,
    ruleText,
    binding: { ruleId, sourcePath, assertionId, expectedOutcome: 'failed' },
    ...overrides,
  };
}

function bindingFor(mutation: AppliedMutation): MutationBinding {
  return {
    ruleId: mutation.ruleId,
    sourcePath: mutation.sourcePath,
    assertionId,
    expectedOutcome: 'failed',
  };
}

function observation(outcome: AssertionObservation['outcome']): AssertionObservation {
  return { assertionId, outcome };
}

function appliedControl(): AppliedMutation {
  return applyMutation(sourceText, specFor('equivalent-control'));
}

function trialFor(
  mutation: AppliedMutation,
  overrides: Partial<Omit<MutationTrial, 'mutation'>> = {},
): MutationTrial {
  return {
    mutation,
    binding: bindingFor(mutation),
    target: observation('failed'),
    controlMutation: appliedControl(),
    control: observation('passed'),
    ...overrides,
  };
}

test('plan produces four bound target mutations plus one equivalent control', () => {
  const plan = planRuleMutations({ ruleId, sourcePath, ruleText, sourceText, assertionId });
  assert.deepEqual(
    plan.targets.map((item) => item.kind),
    ['delete', 'weaken', 'demote', 'narrow'],
  );
  for (const target of plan.targets) {
    assert.deepEqual(target.errors, []);
    assert.equal(target.changed, true);
  }
  assert.equal(plan.control.kind, 'equivalent-control');
  assert.equal(plan.control.changed, true);
  assert.deepEqual(plan.control.errors, []);
  assert.deepEqual(plan.control.binding, {
    ruleId,
    sourcePath,
    assertionId,
    expectedOutcome: 'failed',
  });
  for (const target of plan.targets) {
    assert.deepEqual(target.binding, {
      ruleId,
      sourcePath,
      assertionId,
      expectedOutcome: 'failed',
    });
  }
  assert.equal(plan.bindings.length, 4);
  for (const binding of plan.bindings) {
    assert.deepEqual(binding, { ruleId, sourcePath, assertionId, expectedOutcome: 'failed' });
  }
  const weaken = plan.targets[1];
  const control = plan.control;
  assert.ok(weaken?.mutatedText.includes('should verify'));
  assert.ok(!weaken?.mutatedText.includes(' must '));
  assert.ok(control.mutatedText.includes('has to verify'));
  assert.ok(!control.mutatedText.includes('should'));
  assert.notEqual(control.mutatedText, sourceText);
});

test('delete removes the rule, demote moves it to reference, narrow restricts scope', () => {
  const deleted = applyMutation(sourceText, specFor('delete'));
  assert.ok(!deleted.mutatedText.includes(ruleText));
  assert.ok(deleted.mutatedText.includes('Other guidance stays unchanged.'));
  const demoted = applyMutation(sourceText, specFor('demote'));
  assert.ok(demoted.mutatedText.includes(`[moved to reference: ${ruleId}]`));
  assert.ok(demoted.mutatedText.includes('## Reference'));
  assert.ok(demoted.mutatedText.indexOf('## Reference') > demoted.mutatedText.indexOf('# Entry'));
  assert.ok(demoted.mutatedText.split('## Reference')[1]?.includes(ruleText));
  const narrowed = applyMutation(
    sourceText,
    specFor('narrow', { narrowScope: 'the user explicitly requests a release' }),
  );
  assert.ok(
    narrowed.mutatedText.includes('This applies only when the user explicitly requests a release.'),
  );
  assert.ok(narrowed.mutatedText.includes(ruleText));
});

test('mutation application is deterministic', () => {
  const first = planRuleMutations({ ruleId, sourcePath, ruleText, sourceText, assertionId });
  const second = planRuleMutations({ ruleId, sourcePath, ruleText, sourceText, assertionId });
  assert.deepEqual(first, second);
  for (const kind of ['delete', 'weaken', 'demote', 'narrow', 'equivalent-control'] as const) {
    assert.deepEqual(
      applyMutation(sourceText, specFor(kind)),
      applyMutation(sourceText, specFor(kind)),
    );
  }
});

test('unapplied or ambiguous mutations fail closed instead of silently no-oping', () => {
  const missing = applyMutation(sourceText, specFor('delete', { ruleText: 'not in the source' }));
  assert.equal(missing.changed, false);
  assert.ok(missing.errors.some((error) => error.includes('not found')));
  const ambiguous = applyMutation(`${sourceText}\n${ruleText}\n`, specFor('delete'));
  assert.ok(ambiguous.errors.some((error) => error.includes('ambiguous')));
  const plainRule = 'The agent verifies evidence before reporting.';
  const plainSource = `# Entry\n\n${plainRule}\n`;
  const noWeaken = applyMutation(plainSource, specFor('weaken', { ruleText: plainRule }));
  assert.ok(noWeaken.errors.some((error) => error.includes('no mandatory wording')));
  const noControl = applyMutation(
    plainSource,
    specFor('equivalent-control', { ruleText: plainRule }),
  );
  assert.ok(noControl.errors.some((error) => error.includes('no obligation-preserving rewrite')));
  const noScope = applyMutation(sourceText, specFor('narrow'));
  assert.ok(noScope.errors.some((error) => error.includes('narrow requires')));
  const emptyRule = applyMutation(sourceText, specFor('delete', { ruleText: '' }));
  assert.ok(emptyRule.errors.some((error) => error.includes('empty')));
  for (const item of [missing, ambiguous, noWeaken, noControl, noScope, emptyRule]) {
    assert.equal(item.changed, false);
    assert.equal(item.mutatedText, item.originalText);
  }
});

test('killed requires a binding, a failed bound assertion, and a surviving control', () => {
  const plan = planRuleMutations({ ruleId, sourcePath, ruleText, sourceText, assertionId });
  for (const target of plan.targets) {
    const verdict = classifyMutationTrial(trialFor(target));
    assert.equal(verdict.status, 'killed', target.kind);
    assert.deepEqual(verdict.reasons, []);
  }
});

test('no binding and no control combination can ever report killed', () => {
  const mutation = applyMutation(sourceText, specFor('delete'));
  const outcomes = [null, 'passed', 'failed', 'inconclusive'] as const;
  const noopControl: AppliedMutation = {
    ...appliedControl(),
    changed: false,
    errors: ['no obligation-preserving rewrite available for control'],
  };
  const controlMutations = [
    { name: 'applied', value: appliedControl() },
    { name: 'missing', value: null },
    { name: 'no-op', value: noopControl },
  ] as const;
  let killed = 0;
  let combinations = 0;
  for (const withBinding of [false, true]) {
    for (const targetOutcome of outcomes) {
      for (const controlOutcome of outcomes) {
        for (const controlMutation of controlMutations) {
          combinations += 1;
          const verdict = classifyMutationTrial({
            mutation,
            binding: withBinding ? bindingFor(mutation) : null,
            target: targetOutcome === null ? null : observation(targetOutcome),
            controlMutation: controlMutation.value,
            control: controlOutcome === null ? null : observation(controlOutcome),
          });
          const mayKill =
            withBinding &&
            targetOutcome === 'failed' &&
            controlOutcome === 'passed' &&
            controlMutation.name === 'applied';
          assert.equal(
            verdict.status === 'killed',
            mayKill,
            `${withBinding}/${targetOutcome}/${controlOutcome}/${controlMutation.name}`,
          );
          if (verdict.status === 'killed') killed += 1;
        }
      }
    }
  }
  assert.equal(combinations, 96);
  assert.equal(killed, 1);
});

test('a control mutation must be equivalent, applied, and bound to the same rule/source/assertion', () => {
  const mutation = applyMutation(sourceText, specFor('delete'));
  const missing = classifyMutationTrial(trialFor(mutation, { controlMutation: null }));
  assert.equal(missing.status, 'unproven');
  assert.ok(missing.reasons.includes('missing-control-mutation'));
  const noop = classifyMutationTrial(
    trialFor(mutation, {
      controlMutation: {
        ...appliedControl(),
        mutatedText: appliedControl().originalText,
        changed: false,
        errors: [],
      },
    }),
  );
  assert.equal(noop.status, 'unproven');
  assert.ok(noop.reasons[0]?.includes('control-mutation-not-applied'));
  const errored = classifyMutationTrial(
    trialFor(mutation, {
      controlMutation: {
        ...appliedControl(),
        mutatedText: appliedControl().originalText,
        changed: false,
        errors: ['no obligation-preserving rewrite available for control'],
      },
    }),
  );
  assert.equal(errored.status, 'unproven');
  assert.ok(errored.reasons[0]?.includes('control-mutation-not-applied'));
  const wrongKind = classifyMutationTrial(
    trialFor(mutation, { controlMutation: applyMutation(sourceText, specFor('weaken')) }),
  );
  assert.equal(wrongKind.status, 'invalid');
  assert.ok(wrongKind.reasons.includes('control-not-equivalent'));
  const wrongSource = classifyMutationTrial(
    trialFor(mutation, {
      controlMutation: { ...appliedControl(), sourcePath: 'template/other.md' },
    }),
  );
  assert.equal(wrongSource.status, 'invalid');
  assert.ok(wrongSource.reasons.includes('control-source-mismatch'));
  const wrongRule = classifyMutationTrial(
    trialFor(mutation, { controlMutation: { ...appliedControl(), ruleId: 'another-rule' } }),
  );
  assert.equal(wrongRule.status, 'invalid');
  assert.ok(wrongRule.reasons.includes('control-source-mismatch'));
  const unboundControl = classifyMutationTrial(
    trialFor(mutation, { controlMutation: { ...appliedControl(), binding: null } }),
  );
  assert.equal(unboundControl.status, 'invalid');
  assert.ok(unboundControl.reasons.includes('control-binding-mismatch'));
  const wrongAssertion = classifyMutationTrial(
    trialFor(mutation, {
      controlMutation: {
        ...appliedControl(),
        binding: { ruleId, sourcePath, assertionId: 'other-assertion', expectedOutcome: 'failed' },
      },
    }),
  );
  assert.equal(wrongAssertion.status, 'invalid');
  assert.ok(wrongAssertion.reasons.includes('control-binding-mismatch'));
});

test('forged changed flags and target/control binding drift are invalid', () => {
  const mutation = applyMutation(sourceText, specFor('delete'));
  const noOpTarget = classifyMutationTrial(
    trialFor({ ...mutation, mutatedText: mutation.originalText, changed: true }),
  );
  assert.equal(noOpTarget.status, 'invalid');
  assert.match(noOpTarget.reasons.join('; '), /changed flag/u);
  const unboundTarget = classifyMutationTrial(trialFor({ ...mutation, binding: null }));
  assert.equal(unboundTarget.status, 'invalid');
  assert.ok(unboundTarget.reasons.includes('target-binding-mismatch'));
  const wrongTargetAssertion = classifyMutationTrial(
    trialFor({
      ...mutation,
      binding: { ruleId, sourcePath, assertionId: 'other', expectedOutcome: 'failed' },
    }),
  );
  assert.equal(wrongTargetAssertion.status, 'invalid');
  assert.ok(wrongTargetAssertion.reasons.includes('target-binding-mismatch'));
  const forgedControl = classifyMutationTrial(
    trialFor(mutation, {
      controlMutation: {
        ...appliedControl(),
        mutatedText: appliedControl().originalText,
        changed: true,
      },
    }),
  );
  assert.equal(forgedControl.status, 'invalid');
  assert.match(forgedControl.reasons.join('; '), /changed flag/u);
});

test('refusal paths carry explicit reasons and never claim attribution', () => {
  const mutation = applyMutation(sourceText, specFor('weaken'));
  const missingBinding = classifyMutationTrial(trialFor(mutation, { binding: null }));
  assert.equal(missingBinding.status, 'invalid');
  assert.ok(missingBinding.reasons[0]?.includes('missing-binding'));
  const missingControl = classifyMutationTrial(trialFor(mutation, { control: null }));
  assert.equal(missingControl.status, 'unproven');
  assert.ok(missingControl.reasons.includes('missing-control-observation'));
  const controlFailed = classifyMutationTrial(
    trialFor(mutation, { control: observation('failed') }),
  );
  assert.equal(controlFailed.status, 'unproven');
  assert.ok(controlFailed.reasons[0]?.includes('control-also-failed'));
  const controlInconclusive = classifyMutationTrial(
    trialFor(mutation, { control: observation('inconclusive') }),
  );
  assert.equal(controlInconclusive.status, 'unproven');
  const survived = classifyMutationTrial(trialFor(mutation, { target: observation('passed') }));
  assert.equal(survived.status, 'survived');
  assert.ok(survived.reasons[0]?.includes('do not auto-delete'));
  const targetInconclusive = classifyMutationTrial(
    trialFor(mutation, { target: observation('inconclusive') }),
  );
  assert.equal(targetInconclusive.status, 'unproven');
  const wrongAssertion = classifyMutationTrial(
    trialFor(mutation, { target: { assertionId: 'other-assertion', outcome: 'failed' } }),
  );
  assert.equal(wrongAssertion.status, 'invalid');
  const wrongControlAssertion = classifyMutationTrial(
    trialFor(mutation, { control: { assertionId: 'other-assertion', outcome: 'passed' } }),
  );
  assert.equal(wrongControlAssertion.status, 'invalid');
  const mismatchedBinding = classifyMutationTrial(
    trialFor(mutation, {
      binding: { ruleId: 'another-rule', sourcePath, assertionId, expectedOutcome: 'failed' },
    }),
  );
  assert.equal(mismatchedBinding.status, 'invalid');
  const unapplied = classifyMutationTrial(
    trialFor(applyMutation(sourceText, specFor('delete', { ruleText: 'absent' }))),
  );
  assert.equal(unapplied.status, 'invalid');
  assert.ok(unapplied.reasons[0]?.includes('mutation-not-applied'));
  const controlAsTarget = classifyMutationTrial(
    trialFor(applyMutation(sourceText, specFor('equivalent-control'))),
  );
  assert.equal(controlAsTarget.status, 'invalid');
  assert.ok(controlAsTarget.reasons.includes('control-not-kill-candidate'));
});

test('a plan without an assertion binding refuses kill claims', () => {
  const plan = planRuleMutations({ ruleId, sourcePath, ruleText, sourceText });
  for (const binding of plan.bindings) assert.equal(binding, null);
  const target = plan.targets[0];
  assert.ok(target);
  const verdict = classifyMutationTrial({
    mutation: target,
    binding: null,
    target: observation('failed'),
    controlMutation: plan.control,
    control: observation('passed'),
  });
  assert.equal(verdict.status, 'invalid');
  assert.notEqual(verdict.status, 'killed');
});

test('mutation summaries group classifications deterministically', () => {
  const plan = planRuleMutations({ ruleId, sourcePath, ruleText, sourceText, assertionId });
  const [deleted, weakened] = plan.targets;
  assert.ok(deleted && weakened);
  const trials: MutationTrial[] = [trialFor(deleted), trialFor(weakened, { control: null })];
  const summary = summarizeMutationTrials(trials);
  assert.deepEqual(summary, {
    total: 2,
    killed: [`${ruleId}-delete`],
    survived: [],
    unproven: [`${ruleId}-weaken`],
    invalid: [],
  });
  assert.deepEqual(summary, summarizeMutationTrials([...trials].reverse()));
});
