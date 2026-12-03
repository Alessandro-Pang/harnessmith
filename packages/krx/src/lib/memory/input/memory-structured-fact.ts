/** Structured turn facts for expensive findings / reusable failures. */
export interface StructuredCandidateFact {
  kind: 'finding' | 'experience';
  conclusion: string;
  rationale?: string;
  application?: string;
  evidence: string[];
  sourceRefs: string[];
}

/** Bounded narrative payload carried by structured finding/experience candidates. */
export interface CandidateDetails {
  rationale?: string;
  application?: string;
  evidence: string[];
  sourceRefs: string[];
}

/** Frozen bounds for structured facts; evidence/refs stay bounded single lines. */
export const structuredFactLimits = {
  maxConclusionChars: 4000,
  maxRationaleChars: 4000,
  maxApplicationChars: 4000,
  maxEvidenceItems: 32,
  maxEvidenceItemChars: 500,
  maxSourceRefs: 64,
  maxSourceRefChars: 500,
} as const;

export function validateBoundedLines(
  values: readonly unknown[],
  field: 'evidence' | 'sourceRefs' | 'structuredEvidence' | 'structuredSourceRefs',
  maxItems: number,
  maxChars: number,
): void {
  if (
    values.length < 1 ||
    values.length > maxItems ||
    values.some(
      (item) =>
        typeof item !== 'string' || !item.trim() || /[\r\n]/u.test(item) || item.length > maxChars,
    )
  ) {
    throw new Error(
      `Structured fact ${field} must be 1-${maxItems} bounded single line strings of at most ${maxChars} characters`,
    );
  }
}

/** Fail-closed shape/bounds validation shared by discovery and the payload layer. */
export function validateStructuredFact(fact: StructuredCandidateFact): void {
  if (fact.kind !== 'finding' && fact.kind !== 'experience') {
    throw new Error('Structured fact kind must be finding or experience');
  }
  if (
    typeof fact.conclusion !== 'string' ||
    !fact.conclusion.trim() ||
    fact.conclusion.length > structuredFactLimits.maxConclusionChars
  ) {
    throw new Error(
      `Structured fact conclusion must be a non-empty string of at most ${structuredFactLimits.maxConclusionChars} characters`,
    );
  }
  for (const field of ['rationale', 'application'] as const) {
    const value = fact[field];
    if (
      value !== undefined &&
      (typeof value !== 'string' || value.length > structuredFactLimits.maxRationaleChars)
    ) {
      throw new Error(
        `Structured fact ${field} must be a string of at most ${structuredFactLimits.maxRationaleChars} characters`,
      );
    }
  }
  if (!Array.isArray(fact.evidence) || !Array.isArray(fact.sourceRefs)) {
    throw new Error('Structured fact evidence and sourceRefs must be string arrays');
  }
  validateBoundedLines(
    fact.evidence,
    'evidence',
    structuredFactLimits.maxEvidenceItems,
    structuredFactLimits.maxEvidenceItemChars,
  );
  validateBoundedLines(
    fact.sourceRefs,
    'sourceRefs',
    structuredFactLimits.maxSourceRefs,
    structuredFactLimits.maxSourceRefChars,
  );
}
