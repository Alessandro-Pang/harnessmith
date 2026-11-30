import { readPromptRuleMatrix } from '../domain/prompt-rule-matrix.js';
import type { SuiteCaseResult } from '../suites/evidence/eval-suite-evidence.js';

type PromptRule = {
  id: string;
  guarantee: string;
  evidence?: { verification?: string[] };
};

/** Apply guarantee-aware evidence semantics instead of treating every rule as a Host-only case. */
export function evaluatePromptRuleCoverage(rules: PromptRule[], results: SuiteCaseResult[]) {
  const matrix = readPromptRuleMatrix();
  const entries = new Map(matrix.entries.map((entry) => [entry.ruleId, entry]));
  const required = rules.map((rule) => `prompt-rule:${rule.id}`);
  const unsupported = rules
    .filter((rule) => entries.get(rule.id)?.status === 'unsupported')
    .map((rule) => `prompt-rule:${rule.id}`);
  const executable = rules
    .filter((rule) => {
      const entry = entries.get(rule.id);
      const verification = rule.evidence?.verification ?? [];
      return verification.length > 0 || (entry?.bindings.length ?? 0) > 0;
    })
    .map((rule) => `prompt-rule:${rule.id}`);
  const measured = rules.flatMap((rule) => {
    const id = `prompt-rule:${rule.id}`;
    if (unsupported.includes(id)) return [];
    const entry = entries.get(rule.id);
    const executableVerification = rule.evidence?.verification ?? [];
    if (
      rule.guarantee === 'enforced' &&
      entry?.status === 'verified-executable' &&
      executableVerification.length > 0
    ) {
      return [id];
    }
    return results.some(
      (result) =>
        result.outcome === 'passed' &&
        result.recordRef &&
        result.recordSha256 &&
        result.evidenceKinds?.includes(id),
    )
      ? [id]
      : [];
  });
  return {
    required,
    executable,
    measured,
    unsupported,
    missing: required.filter((id) => !executable.includes(id) && !unsupported.includes(id)),
    unmeasured: required.filter((id) => !measured.includes(id) && !unsupported.includes(id)),
  };
}
