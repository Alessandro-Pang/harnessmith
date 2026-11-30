import type { EvaluationCase } from '../registry/eval-suite-registry.js';

/** Host-neutral evidence actually present in one persisted case record. */
export function baseEvidenceKindsFor(
  entry: EvaluationCase,
  record: Record<string, unknown>,
): string[] {
  const kinds = new Set<string>();
  if (entry.family === 'reasoning') {
    const result = record.result as Record<string, unknown> | undefined;
    const evidence = (result?.evidence ?? record.evidence) as Record<string, unknown> | undefined;
    if (evidence?.routeJson === true) kinds.add('route-json');
    if (evidence?.reasoningSectionRead === true) kinds.add('reasoning-section-read');
    if (Array.isArray(evidence?.requiredArtifacts) && evidence.requiredArtifacts.length > 0)
      kinds.add('required-artifacts');
  }
  if (entry.family === 'memory') {
    const stateEvidence = record.stateEvidence as Record<string, unknown> | undefined;
    if (stateEvidence?.beforeDigest && stateEvidence?.afterDigest)
      kinds.add('memory-state-before-after');
    const verifier = record.verifier as Record<string, unknown> | undefined;
    if (verifier?.passed === true) kinds.add('independent-verifier');
    if (/(handoff|lifecycle|acceptance)/u.test(entry.sourceId)) kinds.add('task-or-handoff-state');
  }
  if (entry.family === 'behavior') {
    if (Array.isArray(record.toolActions) && record.toolActions.length > 0)
      kinds.add('tool-or-command-trace');
    if (
      Array.isArray(record.evidence) &&
      record.evidence.some((item: { kind?: string }) =>
        ['test', 'file', 'log', 'observation'].includes(item.kind ?? ''),
      )
    )
      kinds.add('independent-verifier');
    if (/(task|handoff|acceptance|lifecycle)/u.test(entry.sourceId))
      kinds.add('task-or-handoff-state');
  }
  return [...kinds].sort();
}
