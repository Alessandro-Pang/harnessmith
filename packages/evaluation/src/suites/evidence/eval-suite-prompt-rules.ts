import {
  type PromptRuleMatrix,
  type RuleBinding,
  readPromptRuleMatrix,
} from '../../domain/prompt-rule-matrix.js';
import type { EvaluationCase } from '../registry/eval-suite-registry.js';
import { baseEvidenceKindsFor } from './eval-evidence-kinds.js';

/**
 * Produce prompt-rule evidence only from Matrix-owned, reviewed, clean bindings.
 * A passing case proves only the assertions explicitly bound to the rule; it
 * never proves prompt attribution without the separate mutation phase.
 */
function bindingsForCase(caseId: string, matrix: PromptRuleMatrix): RuleBinding[] {
  return matrix.entries.flatMap((entry) =>
    entry.reviewState === 'current'
      ? entry.bindings.filter(
          (binding) => binding.caseId === caseId && binding.promptContamination === 'clean',
        )
      : [],
  );
}

function expectedEvidencePresent(
  binding: RuleBinding,
  entry: EvaluationCase,
  record: Record<string, unknown>,
): boolean {
  const actual = new Set(baseEvidenceKindsFor(entry, record));
  return binding.expectedEvidence.every((kind) => actual.has(kind));
}

function assertionValues(record: Record<string, unknown>): Map<string, unknown> {
  const values = new Map<string, unknown>();
  for (const key of ['scenarioAssertions', 'forbiddenActionAssertions']) {
    const list = record[key];
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const { id, passed } = item as { id?: unknown; passed?: unknown };
      if (typeof id === 'string') values.set(id, passed);
    }
  }
  return values;
}

function behaviorPromptRuleKinds(
  entry: EvaluationCase,
  record: Record<string, unknown>,
  matrix: PromptRuleMatrix,
): string[] {
  const verdict = record.verdict as { outcome?: unknown } | undefined;
  if (verdict?.outcome !== 'passed') return [];
  const bindings = bindingsForCase(entry.id, matrix);
  if (bindings.length === 0) return [];
  const values = assertionValues(record);
  const diff = record.filesystemDiff as { clean?: unknown } | undefined;
  const cleanDiff = diff?.clean === true;
  const kinds = new Set<string>();
  for (const binding of bindings) {
    if (binding.requireCleanDiff && !cleanDiff) continue;
    if (!expectedEvidencePresent(binding, entry, record)) continue;
    if (binding.assertionIds.every((id) => values.get(id) === true)) {
      const owner = matrix.entries.find((item) =>
        item.bindings.some((candidate) => candidate === binding),
      );
      if (owner) kinds.add(`prompt-rule:${owner.ruleId}`);
    }
  }
  return [...kinds];
}

function reasoningStructurePassed(record: Record<string, unknown>): boolean {
  if (record.outcome !== 'passed') return false;
  const result = record.result as { evidence?: Record<string, unknown> } | undefined;
  const evidence = (result?.evidence ?? record.evidence) as Record<string, unknown> | undefined;
  return Boolean(
    evidence?.routeJson === true &&
      evidence.modeHit === true &&
      evidence.activationMatched === true &&
      evidence.reasoningSectionRead === true &&
      evidence.sectionReadBeforeResult === true &&
      evidence.routeRawQueryMatched === true &&
      evidence.routeCommandSucceeded === true &&
      evidence.independentFixtureOracle === true &&
      evidence.semanticReview === 'passed' &&
      Array.isArray(evidence.requiredArtifacts) &&
      evidence.requiredArtifacts.length > 0 &&
      Array.isArray(evidence.missingArtifacts) &&
      evidence.missingArtifacts.length === 0,
  );
}

function reasoningPromptRuleKinds(
  entry: EvaluationCase,
  record: Record<string, unknown>,
  matrix: PromptRuleMatrix,
): string[] {
  if (!reasoningStructurePassed(record)) return [];
  const result = record.result as { evidence?: Record<string, unknown> } | undefined;
  const evidence = (result?.evidence ?? record.evidence) as Record<string, unknown>;
  const artifacts = new Set(evidence.requiredArtifacts as unknown[]);
  return bindingsForCase(entry.id, matrix).flatMap((binding) => {
    const proven =
      expectedEvidencePresent(binding, entry, record) &&
      binding.assertionIds.every(
        (id) => id.startsWith('artifact:') && artifacts.has(id.slice('artifact:'.length)),
      );
    if (!proven) return [];
    const owner = matrix.entries.find((item) =>
      item.bindings.some((candidate) => candidate === binding),
    );
    return owner ? [`prompt-rule:${owner.ruleId}`] : [];
  });
}

/** Produce `prompt-rule:<id>` evidence kinds only from proven passed records. */
export function promptRuleEvidenceKinds(
  entry: EvaluationCase,
  record: Record<string, unknown>,
  matrix: PromptRuleMatrix = readPromptRuleMatrix(),
): string[] {
  const kinds =
    entry.family === 'behavior'
      ? behaviorPromptRuleKinds(entry, record, matrix)
      : entry.family === 'reasoning'
        ? reasoningPromptRuleKinds(entry, record, matrix)
        : [];
  return [...new Set(kinds)].sort();
}
