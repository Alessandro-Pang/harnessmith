import { existsSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { isExecutableVerificationPath } from '../reporting/capability-evidence.js';
import type { PromptRuleMatrixEntry, RuleBinding } from './prompt-rule-matrix.js';
import type { PromptRuleMatrixContext, PromptRuleRecord } from './prompt-rule-matrix-context.js';

function normalize(text: string): string {
  return text.replace(/\s+/gu, ' ').trim().toLowerCase();
}

/** Conservative verbatim leak check; deeper operational-hint lint stays a declared state. */
function promptLeaksRule(prompt: string, rule: PromptRuleRecord): boolean {
  const normalized = normalize(prompt);
  return (
    normalized.includes(normalize(rule.principle)) || normalized.includes(normalize(rule.action))
  );
}

function pathIssues(root: string, id: string, paths: string[]): string[] {
  return paths.flatMap((path) => {
    if (
      path.startsWith('/') ||
      path.startsWith('\\\\') ||
      /^[A-Za-z]:/u.test(path) ||
      path.split(/[\\/]/u).includes('..')
    ) {
      return [`prompt rule ${id} references unsafe verification path: ${path}`];
    }
    const target = resolve(root, path);
    return target.startsWith(`${resolve(root)}${sep}`) && existsSync(target)
      ? []
      : [`prompt rule ${id} references missing verification path: ${path}`];
  });
}

export function bindingIssues(
  entry: PromptRuleMatrixEntry,
  rule: PromptRuleRecord,
  binding: RuleBinding,
  context: PromptRuleMatrixContext,
): string[] {
  const issues: string[] = [];
  const contract = context.cases.get(binding.caseId);
  if (!contract) {
    issues.push(`prompt rule ${entry.ruleId} binds unknown catalog case: ${binding.caseId}`);
  } else {
    for (const assertionId of binding.assertionIds) {
      if (!contract.assertions.has(assertionId))
        issues.push(
          `prompt rule ${entry.ruleId} binds unknown assertion ${assertionId} on ${binding.caseId}`,
        );
    }
    if (promptLeaksRule(contract.prompt, rule) && binding.promptContamination !== 'contaminated')
      issues.push(
        `prompt rule ${entry.ruleId} binding ${binding.caseId} leaks rule text into the prompt but is not marked contaminated`,
      );
  }
  if (binding.promptContamination === 'contaminated' && !binding.contaminationNote)
    issues.push(
      `prompt rule ${entry.ruleId} contaminated binding ${binding.caseId} requires a contaminationNote`,
    );
  if (Boolean(binding.recordRef) !== Boolean(binding.recordSha256))
    issues.push(
      `prompt rule ${entry.ruleId} binding ${binding.caseId} must pair recordRef with recordSha256`,
    );
  if (binding.negativeControl?.caseId && !context.cases.has(binding.negativeControl.caseId))
    issues.push(
      `prompt rule ${entry.ruleId} negative control references unknown case: ${binding.negativeControl.caseId}`,
    );
  return issues;
}

function hostVerifiedBinding(binding: RuleBinding): boolean {
  return (
    Boolean(binding.recordRef && binding.recordSha256) &&
    binding.promptContamination === 'clean' &&
    Boolean(binding.negativeControl)
  );
}

export function statusIssues(
  entry: PromptRuleMatrixEntry,
  rule: PromptRuleRecord,
  context: PromptRuleMatrixContext,
): string[] {
  const id = entry.ruleId;
  const issues: string[] = [];
  if (['missing', 'inconclusive', 'unsupported'].includes(entry.status) && !entry.statusReason)
    issues.push(`prompt rule ${id} status ${entry.status} requires a statusReason`);
  if (entry.reviewState === 'pending-rereview' && entry.status.startsWith('verified-'))
    issues.push(`prompt rule ${id} pending rereview cannot claim ${entry.status}`);
  if (entry.status === 'unsupported') {
    if (rule.guarantee !== 'host-dependent')
      issues.push(`prompt rule ${id} only host-dependent rules may be unsupported`);
    if (entry.bindings.length > 0)
      issues.push(`unsupported prompt rule ${id} must not keep bindings`);
    return issues;
  }
  if (rule.guarantee === 'enforced') {
    if (rule.verification.length === 0)
      issues.push(`enforced prompt rule ${id} has no executable verification in prompt-rules.yaml`);
    for (const path of rule.verification) {
      if (!isExecutableVerificationPath(path))
        issues.push(`enforced prompt rule ${id} verification is not executable: ${path}`);
    }
    issues.push(...pathIssues(context.root, id, rule.verification));
    if (entry.status === 'verified-host')
      issues.push(
        `enforced prompt rule ${id} is verified by executable verification, not host attribution`,
      );
  } else {
    if (entry.status === 'verified-executable')
      issues.push(`${rule.guarantee} prompt rule ${id} cannot claim verified-executable`);
    if (entry.status === 'verified-host' && !entry.bindings.some(hostVerifiedBinding))
      issues.push(
        `prompt rule ${id} claims verified-host without an attested record on a clean binding with a negative control`,
      );
  }
  return issues;
}

export function mutationIssues(
  entry: PromptRuleMatrixEntry,
  context: PromptRuleMatrixContext,
): string[] {
  const id = entry.ruleId;
  const { mutationPolicy } = entry;
  const issues: string[] = [];
  if (mutationPolicy.mode === 'required' && mutationPolicy.mutations.length === 0)
    issues.push(`prompt rule ${id} requires mutations but declares none`);
  if (mutationPolicy.mode === 'not-applicable' && mutationPolicy.mutations.length > 0)
    issues.push(`prompt rule ${id} not-applicable mutation policy must not declare mutations`);
  const boundCases = new Set(entry.bindings.map((binding) => binding.caseId));
  for (const mutation of mutationPolicy.mutations) {
    if (!boundCases.has(mutation.caseId))
      issues.push(`prompt rule ${id} mutation targets unbound case: ${mutation.caseId}`);
    const contract = context.cases.get(mutation.caseId);
    if (!contract) {
      issues.push(`prompt rule ${id} mutation references unknown case: ${mutation.caseId}`);
    } else if (!contract.assertions.has(mutation.assertionId)) {
      issues.push(
        `prompt rule ${id} mutation binds unknown assertion ${mutation.assertionId} on ${mutation.caseId}`,
      );
    }
  }
  return issues;
}
