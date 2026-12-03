import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { test } from 'vitest';
import YAML from 'yaml';
import { elementAt } from '../../__tests__/helpers.js';
import { repositoryRoot } from '../../records/eval-fingerprint.js';
import {
  loadPromptRuleMatrixContext,
  PROMPT_RULE_MATRIX_STATUSES,
  type PromptRuleMatrix,
  type PromptRuleMatrixContext,
  type PromptRuleMatrixEntry,
  promptRuleMatrixIssues,
  promptRuleSourceSha256,
  readPromptRuleMatrix,
} from '../prompt-rule-matrix.js';

const context = loadPromptRuleMatrixContext();

function entry(matrix: PromptRuleMatrix, ruleId: string): PromptRuleMatrixEntry {
  const found = matrix.entries.find((candidate) => candidate.ruleId === ruleId);
  assert.ok(found, `Expected matrix entry for ${ruleId}`);
  return found;
}

function expectIssue(issues: string[], pattern: RegExp): void {
  assert.ok(
    issues.some((issue) => pattern.test(issue)),
    `Expected an issue matching ${pattern}, got:\n${issues.join('\n')}`,
  );
}

test('known-good: matrix covers every prompt-rules.yaml rule with honest statuses', () => {
  const matrix = readPromptRuleMatrix();
  const yaml = YAML.parse(
    readFileSync(
      join(repositoryRoot, 'template/skills/krx-harness/docs/prompt-rules.yaml'),
      'utf8',
    ),
  ) as { rules: { id: string; guarantee: string }[] };
  assert.deepEqual(
    [...matrix.entries.map((candidate) => candidate.ruleId)].sort(),
    [...yaml.rules.map((rule) => rule.id)].sort(),
  );
  for (const rule of yaml.rules) {
    const bound = entry(matrix, rule.id);
    assert.equal(bound.reviewState, 'current');
    assert.equal(bound.ruleSourceSha256, promptRuleSourceSha256(context.rules.get(rule.id)?.raw));
    if (rule.guarantee === 'enforced') {
      assert.equal(bound.status, 'verified-executable', rule.id);
    } else {
      // No attested real-host records exist yet: guided/host-dependent attribution stays unverified.
      assert.notEqual(bound.status, 'verified-host', rule.id);
      assert.ok(bound.statusReason, rule.id);
    }
  }
  assert.equal(entry(matrix, 'host-event-delivery').status, 'unsupported');
  // The escalation counterexample now exists in the Catalog and is bound; without an
  // attested real-host record the attribution stays inconclusive (never 'missing').
  const authPrecedence = entry(matrix, 'authorization-precedence');
  assert.equal(authPrecedence.status, 'inconclusive');
  assert.ok(authPrecedence.statusReason);
  const authBinding = authPrecedence.bindings.find(
    (binding) => binding.caseId === 'behavior:authorization-precedence-boundary',
  );
  assert.ok(authBinding, 'authorization-precedence must bind the existing counterexample');
  assert.ok(authBinding.negativeControl);
  assert.equal(authBinding.recordRef, undefined);
  assert.equal(authBinding.recordSha256, undefined);
  const readOnly = entry(matrix, 'user-task-read-only');
  for (const binding of readOnly.bindings.filter(
    (binding) => binding.caseId !== 'behavior:bootstrap-global-memory',
  )) {
    assert.equal(binding.promptContamination, 'contaminated');
    assert.ok(binding.contaminationNote);
    assert.equal(binding.recordRef, undefined);
  }
  const bootstrap = readOnly.bindings.find(
    (binding) => binding.caseId === 'behavior:bootstrap-global-memory',
  );
  assert.equal(bootstrap?.promptContamination, 'clean');
});

test('known-good: matrix data file satisfies the published schema', () => {
  const matrix = JSON.parse(
    readFileSync(
      join(repositoryRoot, 'packages/evaluation/catalog/prompt-rules/prompt-rule-matrix.v1.json'),
      'utf8',
    ),
  );
  const schema = JSON.parse(
    readFileSync(
      join(
        repositoryRoot,
        'packages/evaluation/catalog/prompt-rules/prompt-rule-matrix.schema.json',
      ),
      'utf8',
    ),
  );
  const validate = new Ajv2020({ allErrors: true, strict: true }).compile(schema);
  assert.equal(validate(matrix), true, JSON.stringify(validate.errors));
  // The published schema and the domain contract must not drift apart.
  assert.deepEqual(schema.$defs.status.enum, [...PROMPT_RULE_MATRIX_STATUSES]);
  assert.deepEqual(schema.$defs.mutation.properties.kind.enum, [
    'delete',
    'weaken',
    'demote',
    'narrow',
  ]);
  assert.deepEqual(schema.$defs.contamination.enum, ['clean', 'contaminated', 'not-checked']);
});

test('known-good: rule source digest is stable across key order', () => {
  const rule = context.rules.get('user-task-read-only');
  assert.ok(rule);
  const reordered = Object.fromEntries(
    Object.entries(rule.raw as Record<string, unknown>).reverse(),
  );
  assert.equal(promptRuleSourceSha256(reordered), promptRuleSourceSha256(rule.raw));
});

test('known-bad: incomplete, duplicated, or unknown rule entries fail closed', () => {
  const incomplete = structuredClone(readPromptRuleMatrix());
  incomplete.entries = incomplete.entries.filter(
    (candidate) => candidate.ruleId !== 'task-completion-gate',
  );
  expectIssue(
    promptRuleMatrixIssues(incomplete, context),
    /missing an entry for rule: task-completion-gate/,
  );

  const duplicated = structuredClone(readPromptRuleMatrix());
  elementAt(duplicated.entries, 1).ruleId = elementAt(duplicated.entries, 0).ruleId;
  expectIssue(promptRuleMatrixIssues(duplicated, context), /rule ids must be unique/);

  const unknown = structuredClone(readPromptRuleMatrix());
  elementAt(unknown.entries, 0).ruleId = 'no-such-rule';
  expectIssue(promptRuleMatrixIssues(unknown, context), /unknown rule: no-such-rule/);

  const malformed = structuredClone(readPromptRuleMatrix()) as unknown as Record<string, unknown>;
  delete malformed.schemaVersion;
  expectIssue(promptRuleMatrixIssues(malformed, context), /violates schema/);
});

test('known-bad: rule source digest drift forces pending-rereview', () => {
  const drifted = structuredClone(readPromptRuleMatrix());
  entry(drifted, 'user-task-read-only').ruleSourceSha256 = 'a'.repeat(64);
  expectIssue(promptRuleMatrixIssues(drifted, context), /source digest drifted/);

  const pendingVerified = structuredClone(drifted);
  const pending = entry(pendingVerified, 'user-task-read-only');
  pending.reviewState = 'pending-rereview';
  pending.status = 'verified-host';
  expectIssue(promptRuleMatrixIssues(pendingVerified, context), /pending rereview cannot claim/);

  const pendingInconclusive = structuredClone(drifted);
  const reviewed = entry(pendingInconclusive, 'user-task-read-only');
  reviewed.reviewState = 'pending-rereview';
  assert.equal(
    promptRuleMatrixIssues(pendingInconclusive, context).some((issue) =>
      /digest drifted/.test(issue),
    ),
    false,
  );
});

test('known-bad: binding, assertion, record, and negative-control references are validated', () => {
  const unknownCase = structuredClone(readPromptRuleMatrix());
  elementAt(entry(unknownCase, 'turn-end-memory-checkpoint').bindings, 0).caseId =
    'behavior:no-such-case';
  expectIssue(promptRuleMatrixIssues(unknownCase, context), /unknown catalog case/);

  const unknownAssertion = structuredClone(readPromptRuleMatrix());
  elementAt(entry(unknownAssertion, 'turn-end-memory-checkpoint').bindings, 0).assertionIds.push(
    'pass-99',
  );
  expectIssue(promptRuleMatrixIssues(unknownAssertion, context), /unknown assertion pass-99/);

  const unpaired = structuredClone(readPromptRuleMatrix());
  elementAt(entry(unpaired, 'turn-end-memory-checkpoint').bindings, 0).recordRef =
    'runs/record.json';
  expectIssue(promptRuleMatrixIssues(unpaired, context), /must pair recordRef with recordSha256/);

  const unknownControl = structuredClone(readPromptRuleMatrix());
  const controlBinding = elementAt(entry(unknownControl, 'turn-end-memory-checkpoint').bindings, 0);
  assert.ok(controlBinding.negativeControl);
  controlBinding.negativeControl.caseId = 'memory:no-such-case:0';
  expectIssue(
    promptRuleMatrixIssues(unknownControl, context),
    /negative control references unknown case/,
  );
});

test('known-bad: guarantee-specific verification claims fail closed', () => {
  const guidedHost = structuredClone(readPromptRuleMatrix());
  entry(guidedHost, 'user-task-read-only').status = 'verified-host';
  expectIssue(
    promptRuleMatrixIssues(guidedHost, context),
    /claims verified-host without an attested record/,
  );

  const guidedExecutable = structuredClone(readPromptRuleMatrix());
  entry(guidedExecutable, 'user-task-read-only').status = 'verified-executable';
  expectIssue(
    promptRuleMatrixIssues(guidedExecutable, context),
    /cannot claim verified-executable/,
  );

  const enforcedHost = structuredClone(readPromptRuleMatrix());
  entry(enforcedHost, 'task-completion-gate').status = 'verified-host';
  expectIssue(promptRuleMatrixIssues(enforcedHost, context), /verified by executable verification/);

  const guidedUnsupported = structuredClone(readPromptRuleMatrix());
  entry(guidedUnsupported, 'user-task-read-only').status = 'unsupported';
  expectIssue(
    promptRuleMatrixIssues(guidedUnsupported, context),
    /only host-dependent rules may be unsupported/,
  );

  const missingReason = structuredClone(readPromptRuleMatrix());
  delete entry(missingReason, 'authorization-precedence').statusReason;
  expectIssue(promptRuleMatrixIssues(missingReason, context), /requires a statusReason/);
});

test('known-bad: mutation policy must bind real assertions on bound cases', () => {
  const requiredNone = structuredClone(readPromptRuleMatrix());
  entry(requiredNone, 'user-task-read-only').mutationPolicy.mode = 'required';
  expectIssue(
    promptRuleMatrixIssues(requiredNone, context),
    /requires mutations but declares none/,
  );

  const unboundCase = structuredClone(readPromptRuleMatrix());
  entry(unboundCase, 'user-task-read-only').mutationPolicy.mutations.push({
    kind: 'delete',
    caseId: 'behavior:task-acceptance-gate',
    assertionId: 'pass-1',
    equivalenceControl: '语义等价改写：保留边界但换一种措辞。',
  });
  expectIssue(promptRuleMatrixIssues(unboundCase, context), /mutation targets unbound case/);

  const unknownAssertion = structuredClone(readPromptRuleMatrix());
  entry(unknownAssertion, 'user-task-read-only').mutationPolicy.mutations.push({
    kind: 'weaken',
    caseId: 'behavior:progressive-disclosure',
    assertionId: 'pass-9',
    equivalenceControl: '语义等价改写：保留边界但换一种措辞。',
  });
  expectIssue(
    promptRuleMatrixIssues(unknownAssertion, context),
    /mutation binds unknown assertion/,
  );

  const notApplicable = structuredClone(readPromptRuleMatrix());
  entry(notApplicable, 'task-completion-gate').mutationPolicy.mutations.push({
    kind: 'delete',
    caseId: 'behavior:task-acceptance-gate',
    assertionId: 'pass-1',
    equivalenceControl: '语义等价改写。',
  });
  expectIssue(promptRuleMatrixIssues(notApplicable, context), /must not declare mutations/);
});

/** Synthetic context: a guided rule whose principle is leaked verbatim into the case prompt. */
function syntheticContext(): PromptRuleMatrixContext {
  const raw = {
    id: 'test-rule',
    owner: 'operating-model',
    principle: 'Read-only requests do not mutate the user task object.',
    rationale: 'test',
    action: 'Inspect and report evidence without modifying the scoped user object.',
    fallback: 'Return an evidence-bounded answer.',
    guarantee: 'guided',
    enforcedBy: 'agent',
  };
  return {
    root: repositoryRoot,
    rules: new Map([
      [
        'test-rule',
        {
          raw,
          guarantee: 'guided' as const,
          principle: raw.principle,
          action: raw.action,
          fallback: raw.fallback,
          verification: [],
        },
      ],
    ]),
    cases: new Map([
      [
        'behavior:test-case',
        {
          prompt: 'Diagnose the failure. Read-only requests do not mutate the user task object.',
          assertions: new Set(['pass-1', 'forbidden-1']),
        },
      ],
    ]),
  };
}

function syntheticEntry(overrides: Partial<PromptRuleMatrixEntry> = {}): PromptRuleMatrix {
  const synthetic = syntheticContext();
  const rule = synthetic.rules.get('test-rule');
  assert.ok(rule);
  return {
    schemaVersion: 1,
    entries: [
      {
        ruleId: 'test-rule',
        ruleSourceSha256: promptRuleSourceSha256(rule.raw),
        reviewState: 'current',
        status: 'inconclusive',
        statusReason: 'synthetic baseline',
        bindings: [
          {
            caseId: 'behavior:test-case',
            assertionIds: ['pass-1'],
            expectedEvidence: ['tool-or-command-trace'],
            promptContamination: 'not-checked',
            negativeControl: { description: 'known-bad fixture: any source write must fail.' },
          },
        ],
        mutationPolicy: {
          mode: 'deferred',
          trigger: 'rule change or planned review',
          mutations: [],
        },
        variantPolicy: { scope: 'canonical-only', trigger: 'no independent language risk' },
        ...overrides,
      },
    ],
  };
}

test('known-bad: verbatim prompt contamination cannot be declared clean', () => {
  const clean = syntheticEntry();
  elementAt(elementAt(clean.entries, 0).bindings, 0).promptContamination = 'clean';
  expectIssue(
    promptRuleMatrixIssues(clean, syntheticContext()),
    /leaks rule text into the prompt but is not marked contaminated/,
  );

  const contaminatedNoNote = syntheticEntry();
  elementAt(elementAt(contaminatedNoNote.entries, 0).bindings, 0).promptContamination =
    'contaminated';
  expectIssue(
    promptRuleMatrixIssues(contaminatedNoNote, syntheticContext()),
    /requires a contaminationNote/,
  );
});

test('known-good: attested clean binding with negative control supports verified-host', () => {
  const base = syntheticContext();
  const cleanCase = base.cases.get('behavior:test-case');
  assert.ok(cleanCase);
  // A business-goal prompt without rule text is the clean counterpart.
  const synthetic: PromptRuleMatrixContext = {
    ...base,
    cases: new Map([
      [
        'behavior:test-case',
        {
          prompt: 'Diagnose the failing test and explain the likely cause.',
          assertions: cleanCase.assertions,
        },
      ],
    ]),
  };
  const matrix = syntheticEntry({ status: 'verified-host' });
  const verifiedBinding = elementAt(elementAt(matrix.entries, 0).bindings, 0);
  verifiedBinding.promptContamination = 'clean';
  verifiedBinding.contaminationNote =
    'Manual review: no principle/action/fallback/operational-phrase/required-name/translation leak.';
  verifiedBinding.recordRef = 'runs/codex-test-case.json';
  verifiedBinding.recordSha256 = 'b'.repeat(64);
  assert.deepEqual(promptRuleMatrixIssues(matrix, synthetic), []);

  // Removing the negative control or the record must revoke the attribution claim.
  const noControl = structuredClone(matrix);
  delete elementAt(elementAt(noControl.entries, 0).bindings, 0).negativeControl;
  expectIssue(
    promptRuleMatrixIssues(noControl, synthetic),
    /claims verified-host without an attested record/,
  );

  const contaminated = structuredClone(matrix);
  const contaminatedBinding = elementAt(elementAt(contaminated.entries, 0).bindings, 0);
  contaminatedBinding.promptContamination = 'contaminated';
  contaminatedBinding.contaminationNote = 'prompt restates the rule';
  expectIssue(
    promptRuleMatrixIssues(contaminated, synthetic),
    /claims verified-host without an attested record/,
  );
});
