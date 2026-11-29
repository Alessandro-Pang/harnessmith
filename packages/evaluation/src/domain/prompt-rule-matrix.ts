import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AnySchema } from 'ajv';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { repositoryRoot } from '../records/eval-fingerprint.js';
import {
  loadPromptRuleMatrixContext,
  type PromptRuleMatrixContext,
  promptRuleSourceSha256,
} from './prompt-rule-matrix-context.js';
import { bindingIssues, mutationIssues, statusIssues } from './prompt-rule-matrix-validation.js';

export {
  loadPromptRuleMatrixContext,
  type PromptRuleMatrixContext,
  promptRuleSourceSha256,
} from './prompt-rule-matrix-context.js';

/**
 * Prompt Rule Matrix base contract (design 2026-11-29 §7).
 *
 * Rule id, guarantee and owner stay owned by prompt-rules.yaml; this matrix only binds rules to
 * catalog cases, assertions, expected evidence, negative controls, mutation policy and prompt
 * contamination constraints. A rule source digest change forces `pending-rereview` so new prompt
 * text cannot bypass rule review. Guided/host-dependent attribution requires an attested real-host
 * record on a clean binding; enforced rules require executable verification.
 */
export const PROMPT_RULE_MATRIX_STATUSES = [
  'verified-host',
  'verified-executable',
  'inconclusive',
  'missing',
  'unsupported',
] as const;
type PromptRuleMatrixStatus = (typeof PROMPT_RULE_MATRIX_STATUSES)[number];

type MutationKind = 'delete' | 'weaken' | 'demote' | 'narrow';
type PromptContaminationState = 'clean' | 'contaminated' | 'not-checked';

export type RuleBinding = {
  caseId: string;
  assertionIds: string[];
  /** Recommended vocabulary: coverage.v1.json requiredHostEvidence kinds. */
  expectedEvidence: string[];
  promptContamination: PromptContaminationState;
  contaminationNote?: string;
  recordRef?: string;
  recordSha256?: string;
  negativeControl?: { description: string; caseId?: string };
  requireCleanDiff?: boolean;
};

type MutationPolicy = {
  mode: 'required' | 'deferred' | 'not-applicable';
  trigger: string;
  mutations: {
    kind: MutationKind;
    caseId: string;
    assertionId: string;
    equivalenceControl: string;
  }[];
};

export type PromptRuleMatrixEntry = {
  ruleId: string;
  ruleSourceSha256: string;
  reviewState: 'current' | 'pending-rereview';
  status: PromptRuleMatrixStatus;
  statusReason?: string;
  bindings: RuleBinding[];
  mutationPolicy: MutationPolicy;
  variantPolicy: {
    scope: 'canonical-only' | 'independent-language-risk' | 'on-demand';
    trigger: string;
  };
};

export type PromptRuleMatrix = {
  schemaVersion: 1;
  entries: PromptRuleMatrixEntry[];
};

const matrixPath = join(
  repositoryRoot,
  'packages/evaluation/catalog/prompt-rules/prompt-rule-matrix.v1.json',
);
const schemaPath = join(
  repositoryRoot,
  'packages/evaluation/catalog/prompt-rules/prompt-rule-matrix.schema.json',
);

/** Pure validator: schema, full rule coverage, digest drift, guarantee and binding contracts. */
export function promptRuleMatrixIssues(
  matrix: unknown,
  context: PromptRuleMatrixContext,
): string[] {
  const schema = JSON.parse(readFileSync(schemaPath, 'utf8')) as AnySchema;
  const validate = new Ajv2020({ allErrors: true, strict: true }).compile(schema);
  if (!validate(matrix))
    return [`Prompt rule matrix violates schema: ${JSON.stringify(validate.errors)}`];
  const typed = matrix as PromptRuleMatrix;
  const issues: string[] = [];
  const ids = typed.entries.map((entry) => entry.ruleId);
  if (new Set(ids).size !== ids.length) issues.push('Prompt rule matrix rule ids must be unique');
  const entries = new Map(typed.entries.map((entry) => [entry.ruleId, entry]));
  for (const ruleId of context.rules.keys()) {
    if (!entries.has(ruleId))
      issues.push(`Prompt rule matrix is missing an entry for rule: ${ruleId}`);
  }
  for (const entry of typed.entries) {
    const rule = context.rules.get(entry.ruleId);
    if (!rule) {
      issues.push(`Prompt rule matrix references unknown rule: ${entry.ruleId}`);
      continue;
    }
    if (
      entry.ruleSourceSha256 !== promptRuleSourceSha256(rule.raw) &&
      entry.reviewState !== 'pending-rereview'
    )
      issues.push(
        `prompt rule ${entry.ruleId} source digest drifted; mark reviewState pending-rereview`,
      );
    issues.push(...statusIssues(entry, rule, context));
    for (const binding of entry.bindings)
      issues.push(...bindingIssues(entry, rule, binding, context));
    issues.push(...mutationIssues(entry, context));
  }
  return issues;
}

export function readPromptRuleMatrix(raw?: PromptRuleMatrix): PromptRuleMatrix {
  const matrix = raw ?? (JSON.parse(readFileSync(matrixPath, 'utf8')) as PromptRuleMatrix);
  const issues = promptRuleMatrixIssues(matrix, loadPromptRuleMatrixContext());
  if (issues.length > 0)
    throw new Error(`Prompt rule matrix contract failed:\n${issues.join('\n')}`);
  return matrix;
}
