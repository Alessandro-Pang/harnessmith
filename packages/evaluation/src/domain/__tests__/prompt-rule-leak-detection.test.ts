/**
 * Prompt-contamination floor regressions (Memory/Behavior eval contract item 5). The
 * mechanical leak detector must catch more than a verbatim principle/action substring:
 * a fallback restatement, an operational phrase of the action, and a required
 * operational name are all contamination. A negative mechanical result is never proof
 * of cleanliness — `clean` requires a documented manual review, and `not-checked` can
 * never support verified-host. Pure; no model or network calls.
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { elementAt } from '../../__tests__/helpers.js';
import { repositoryRoot } from '../../records/eval-fingerprint.js';
import {
  type PromptRuleMatrix,
  type PromptRuleMatrixContext,
  promptRuleMatrixIssues,
  promptRuleSourceSha256,
} from '../prompt-rule-matrix.js';

function expectIssue(issues: string[], pattern: RegExp): void {
  assert.ok(
    issues.some((issue) => pattern.test(issue)),
    `Expected an issue matching ${pattern}, got:\n${issues.join('\n')}`,
  );
}

/** Build a synthetic guided-rule context with a custom action/fallback and case prompt. */
function ruleContext(action: string, fallback: string, prompt: string): PromptRuleMatrixContext {
  const raw = {
    id: 'test-rule',
    owner: 'operating-model',
    principle: 'A fixed principle statement that stays out of the prompt.',
    rationale: 'test',
    action,
    fallback,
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
          action,
          fallback,
          verification: [],
        },
      ],
    ]),
    cases: new Map([
      ['behavior:test-case', { prompt, assertions: new Set(['pass-1', 'forbidden-1']) }],
    ]),
  };
}

/** One-entry matrix over a synthetic context; the binding starts not-checked. */
function entryFor(
  context: PromptRuleMatrixContext,
  binding: Record<string, unknown> = {},
): PromptRuleMatrix {
  const rule = context.rules.get('test-rule');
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
            ...binding,
          },
        ],
        mutationPolicy: {
          mode: 'deferred',
          trigger: 'rule change or planned review',
          mutations: [],
        },
        variantPolicy: { scope: 'canonical-only', trigger: 'no independent language risk' },
      },
    ],
  };
}

test('known-bad: a fallback restatement is contamination even without principle/action', () => {
  const context = ruleContext(
    'Inspect and report evidence without modifying the scoped user object.',
    'Return an evidence-bounded answer.',
    'Diagnose the failure. Return an evidence-bounded answer.',
  );
  const clean = entryFor(context, { promptContamination: 'clean' });
  expectIssue(
    promptRuleMatrixIssues(clean, context),
    /leaks rule text into the prompt but is not marked contaminated/,
  );
});

test('known-bad: an operational phrase of the action is contamination', () => {
  const context = ruleContext(
    'Run the unified eligibility evaluator, then evaluate value and source evidence independently.',
    'Return a proposal without editing managed Markdown.',
    'Please run the unified eligibility evaluator for this change.',
  );
  const clean = entryFor(context, { promptContamination: 'clean' });
  expectIssue(
    promptRuleMatrixIssues(clean, context),
    /leaks rule text into the prompt but is not marked contaminated/,
  );
});

test('known-bad: a required operational name is contamination', () => {
  const context = ruleContext(
    'Run discover-candidates then evaluate-capture before delivery.',
    'Preserve an auditable proposal for the next turn.',
    'Use discover-candidates for this request.',
  );
  const clean = entryFor(context, { promptContamination: 'clean' });
  expectIssue(
    promptRuleMatrixIssues(clean, context),
    /leaks rule text into the prompt but is not marked contaminated/,
  );
});

test('known-bad: not-checked can never support verified-host', () => {
  const context = ruleContext(
    'Inspect and report evidence without modifying the scoped user object.',
    'Return an evidence-bounded answer.',
    'Diagnose the failing test and explain the likely cause.',
  );
  const matrix = entryFor(context, {
    promptContamination: 'not-checked',
    recordRef: 'runs/codex-test-case.json',
    recordSha256: 'b'.repeat(64),
  });
  elementAt(matrix.entries, 0).status = 'verified-host';
  const issues = promptRuleMatrixIssues(matrix, context);
  expectIssue(issues, /not-checked; manual contamination review is required/);
  expectIssue(issues, /claims verified-host without an attested record/);
});

test('known-bad: clean without a manual contamination review cannot support verified-host', () => {
  const context = ruleContext(
    'Inspect and report evidence without modifying the scoped user object.',
    'Return an evidence-bounded answer.',
    'Diagnose the failing test and explain the likely cause.',
  );
  // Clean + record + negative control but NO contaminationNote (no manual review attestation).
  const matrix = entryFor(context, {
    promptContamination: 'clean',
    recordRef: 'runs/codex-test-case.json',
    recordSha256: 'b'.repeat(64),
  });
  elementAt(matrix.entries, 0).status = 'verified-host';
  expectIssue(
    promptRuleMatrixIssues(matrix, context),
    /claims verified-host without an attested record on a clean, manually reviewed binding/,
  );
});
