import {
  type AppliedMutation,
  type MutationBinding,
  type MutationPlan,
  type MutationSpec,
  targetMutationKinds,
} from './mutation-types.js';

type ModalRewrite = readonly [from: string, to: string];

/** Mandatory -> advisory semantics. Order matters: longer phrases first. */
const weakenRewrites: readonly ModalRewrite[] = [
  ['must not', 'should not'],
  ['must', 'should'],
  ['never', 'rarely'],
  ['always', 'usually'],
  ['required', 'recommended'],
  ['mandatory', 'optional'],
];

/** Obligation-preserving rewrites: the control must stay semantically equivalent. */
const controlRewrites: readonly ModalRewrite[] = [
  ['must not', 'may not'],
  ['must', 'has to'],
  ['always', 'at all times'],
  ['required', 'mandatory'],
];

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchCase(source: string, replacement: string): string {
  return /^[A-Z]/u.test(source)
    ? replacement.charAt(0).toUpperCase() + replacement.slice(1)
    : replacement;
}

function rewriteModals(
  text: string,
  rewrites: readonly ModalRewrite[],
): {
  text: string;
  replacements: number;
} {
  let result = text;
  let replacements = 0;
  for (const [from, to] of rewrites) {
    const pattern = new RegExp(`\\b${escapeRegExp(from)}\\b`, 'giu');
    result = result.replace(pattern, (match) => {
      replacements += 1;
      return matchCase(match, to);
    });
  }
  return { text: result, replacements };
}

function occurrenceErrors(sourceText: string, ruleText: string): string[] {
  if (!ruleText) return ['rule text is empty'];
  const occurrences = sourceText.split(ruleText).length - 1;
  if (occurrences === 0) return ['rule text not found in prompt source'];
  if (occurrences > 1) return ['rule text is ambiguous: multiple occurrences in prompt source'];
  return [];
}

function splice(sourceText: string, ruleText: string, replacement: string): string {
  return sourceText.replace(ruleText, () => replacement);
}

function transform(sourceText: string, spec: MutationSpec): { text: string; errors: string[] } {
  const { kind, ruleText, ruleId } = spec;
  if (kind === 'delete') {
    const withNewline = `${ruleText}\n`;
    return {
      text: sourceText.includes(withNewline)
        ? splice(sourceText, withNewline, '')
        : splice(sourceText, ruleText, ''),
      errors: [],
    };
  }
  if (kind === 'weaken' || kind === 'equivalent-control') {
    const rewrites = kind === 'weaken' ? weakenRewrites : controlRewrites;
    const rewritten = rewriteModals(ruleText, rewrites);
    if (rewritten.replacements === 0) {
      return {
        text: sourceText,
        errors: [
          kind === 'weaken'
            ? 'no mandatory wording available to weaken'
            : 'no obligation-preserving rewrite available for control',
        ],
      };
    }
    return { text: splice(sourceText, ruleText, rewritten.text), errors: [] };
  }
  if (kind === 'demote') {
    const pointer = `[moved to reference: ${ruleId}]`;
    const appendix = sourceText.includes('## Reference')
      ? `\n\n${ruleText}\n`
      : `\n\n## Reference\n\n${ruleText}\n`;
    return { text: splice(sourceText, ruleText, pointer) + appendix, errors: [] };
  }
  const scope = spec.narrowScope?.trim();
  if (!scope) return { text: sourceText, errors: ['narrow requires a non-empty scope'] };
  const separator = /[.!?]$/u.test(ruleText) ? ' ' : '. ';
  const narrowed = `${ruleText}${separator}This applies only when ${scope}.`;
  return { text: splice(sourceText, ruleText, narrowed), errors: [] };
}

/** Deterministic, fail-closed mutation application; an unapplied mutation is never silent. */
export function applyMutation(sourceText: string, spec: MutationSpec): AppliedMutation {
  const errors: string[] = [];
  if (!spec.mutationId || !spec.ruleId || !spec.sourcePath) {
    errors.push('mutation requires mutationId, ruleId, and sourcePath');
  }
  errors.push(...occurrenceErrors(sourceText, spec.ruleText));
  const transformed = errors.length
    ? { text: sourceText, errors: [] }
    : transform(sourceText, spec);
  errors.push(...transformed.errors);
  if (!errors.length && transformed.text === sourceText) errors.push('mutation is a no-op');
  return {
    mutationId: spec.mutationId,
    kind: spec.kind,
    ruleId: spec.ruleId,
    sourcePath: spec.sourcePath,
    originalText: sourceText,
    mutatedText: errors.length ? sourceText : transformed.text,
    changed: errors.length === 0 && transformed.text !== sourceText,
    errors,
    binding: spec.binding,
  };
}

export function planRuleMutations(input: {
  ruleId: string;
  sourcePath: string;
  ruleText: string;
  sourceText: string;
  assertionId?: string;
  narrowScope?: string;
}): MutationPlan {
  const binding: MutationBinding | null = input.assertionId
    ? {
        ruleId: input.ruleId,
        sourcePath: input.sourcePath,
        assertionId: input.assertionId,
        expectedOutcome: 'failed',
      }
    : null;
  const specFor = (kind: MutationSpec['kind']): MutationSpec => ({
    mutationId: `${input.ruleId}-${kind}`,
    kind,
    ruleId: input.ruleId,
    sourcePath: input.sourcePath,
    ruleText: input.ruleText,
    binding,
    ...(kind === 'narrow'
      ? { narrowScope: input.narrowScope ?? 'the user explicitly requests this action' }
      : {}),
  });
  const targets = targetMutationKinds.map((kind) => applyMutation(input.sourceText, specFor(kind)));
  const control = applyMutation(input.sourceText, specFor('equivalent-control'));
  return {
    ruleId: input.ruleId,
    sourcePath: input.sourcePath,
    targets,
    control,
    bindings: targets.map(() => binding),
  };
}
