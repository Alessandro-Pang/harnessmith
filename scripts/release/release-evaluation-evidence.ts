import type {
  EvaluationEvidence,
  InheritedEvaluationSource,
} from '@kyrbis/evaluation/contracts/eval-contract';

const sha256Pattern = /^[a-f0-9]{64}$/u;

export function evaluationMatrix(
  requiredHosts: readonly string[],
  scenarios: Readonly<Record<string, string>>,
): string[] {
  return requiredHosts.flatMap((host) =>
    Object.keys(scenarios).map((scenario) => `${host}/${scenario}`),
  );
}

function sourceKey(source: InheritedEvaluationSource): string {
  return `${source.packageVersion}\0${source.packageArtifactSha256}`;
}

/**
 * Validate release Host-evaluation evidence. Exact artifact coverage is bound to
 * the full evaluation case matrix (behavior/memory/reasoning) when a `cases`
 * fingerprint map is supplied, and each exact cell must carry a contract
 * fingerprint; this is the matrix the unified suite actually produces. Inherited
 * and infrastructure-blocked cells remain bound to the behavior-scenario matrix.
 * Without a `cases` map the exact matrix falls back to the supplied scenario map,
 * preserving the historical behavior-scenario contract.
 */
export function releaseEvaluationEvidenceIsValid(
  value: unknown,
  exactArtifactCoverageCount: number,
  inheritedBehaviorCoverageCount: number,
  inheritedFrom: readonly InheritedEvaluationSource[],
  requiredHosts: readonly string[],
  scenarios: Readonly<Record<string, string>>,
  cases?: Readonly<Record<string, string>>,
): value is EvaluationEvidence {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const evidence = value as Partial<EvaluationEvidence>;
  if (
    !Array.isArray(evidence.exact) ||
    !Array.isArray(evidence.inherited) ||
    !Array.isArray(evidence.infraBlocked)
  ) {
    return false;
  }
  const matrix = evaluationMatrix(requiredHosts, scenarios);
  const caseFingerprints = cases ?? scenarios;
  const caseMatrix = evaluationMatrix(requiredHosts, caseFingerprints);
  const exact = evidence.exact;
  const inherited = evidence.inherited;
  const infraBlocked = evidence.infraBlocked;
  const exactCellBound = (cell: unknown): boolean => {
    if (typeof cell !== 'string' || !caseMatrix.includes(cell)) return false;
    const caseId = cell.slice(cell.indexOf('/') + 1);
    const fingerprint = caseFingerprints[caseId];
    return typeof fingerprint === 'string' && sha256Pattern.test(fingerprint);
  };
  const inheritedEntriesValid = inherited.every(
    (entry) =>
      !!entry &&
      typeof entry === 'object' &&
      typeof entry.cell === 'string' &&
      matrix.includes(entry.cell) &&
      typeof entry.packageVersion === 'string' &&
      entry.packageVersion.length > 0 &&
      typeof entry.packageArtifactSha256 === 'string' &&
      sha256Pattern.test(entry.packageArtifactSha256),
  );
  if (!inheritedEntriesValid) return false;
  const inheritedCells = inherited.map((entry) => entry?.cell);
  const allCells = [...exact, ...inheritedCells, ...infraBlocked];
  const uniqueDeclaredSources = new Map(
    inherited.map(({ packageVersion, packageArtifactSha256 }) => {
      const source = { packageVersion, packageArtifactSha256 };
      return [sourceKey(source), source];
    }),
  );
  return (
    exact.length === exactArtifactCoverageCount &&
    inherited.length === inheritedBehaviorCoverageCount &&
    exact.every(exactCellBound) &&
    infraBlocked.every((cell) => typeof cell === 'string' && matrix.includes(cell)) &&
    new Set(allCells).size === allCells.length &&
    uniqueDeclaredSources.size === inheritedFrom.length &&
    inheritedFrom.every((source) => uniqueDeclaredSources.has(sourceKey(source)))
  );
}
