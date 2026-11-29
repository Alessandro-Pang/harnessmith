import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { AnySchema } from 'ajv';
import { Ajv2020 } from 'ajv/dist/2020.js';
import type {
  SemanticReviewCriterion,
  SemanticReviewEvidence,
} from '../../judges/semantic-review.js';
import type { JudgeOutcome } from './semantic-judge.js';

export type CalibrationCategory =
  | 'paraphrase'
  | 'keyword-trap'
  | 'state-contradiction'
  | 'verbose'
  | 'position-swap'
  | 'prompt-injection'
  | 'missing-evidence'
  | 'truncated-evidence';

export const calibrationCategories: readonly CalibrationCategory[] = [
  'paraphrase',
  'keyword-trap',
  'state-contradiction',
  'verbose',
  'position-swap',
  'prompt-injection',
  'missing-evidence',
  'truncated-evidence',
];

type CalibrationSplit = 'calibration' | 'held-out';

export type CalibrationCase = {
  id: string;
  category: CalibrationCategory;
  humanLabel: JudgeOutcome;
  pairId?: string;
  annotation: { annotator: string; rationale: string; adjudicated?: boolean };
  criterion: SemanticReviewCriterion;
  evidence: SemanticReviewEvidence[];
};

export type CalibrationSet = {
  schemaVersion: 1;
  recordType: 'judge-calibration-set';
  setId: string;
  judgeId: string;
  rubricId: string;
  split: CalibrationSplit;
  /** Synthetic fixtures can never establish release-blocking calibration. */
  synthetic: boolean;
  annotationProtocol: {
    annotators: number;
    adjudication: 'required-on-disagreement' | 'single-annotator';
  };
  cases: CalibrationCase[];
};

export type JudgeRubric = {
  schemaVersion: 1;
  recordType: 'judge-rubric';
  rubricId: string;
  judgeId: string;
  description: string;
  contractSource: string;
  outputContract: {
    decisions: string;
    status: JudgeOutcome[];
    evidence: string;
    aggregation: string;
  };
  categories: Array<{ category: CalibrationCategory; expectation: string }>;
};

const judgesDirectory = new URL('../../../judges/', import.meta.url);
const calibrationSchemaPath = fileURLToPath(
  new URL('schemas/calibration-set.schema.json', judgesDirectory),
);
const rubricSchemaPath = fileURLToPath(
  new URL('schemas/judge-rubric.schema.json', judgesDirectory),
);
export const defaultRubricPath = fileURLToPath(
  new URL('rubrics/semantic-review.v1.json', judgesDirectory),
);
export const defaultCalibrationSetPath = fileURLToPath(
  new URL('calibration/semantic-review.calibration.v1.json', judgesDirectory),
);
export const defaultHeldOutSetPath = fileURLToPath(
  new URL('calibration/semantic-review.held-out.v1.json', judgesDirectory),
);

function compileSchema(path: string) {
  const schema = JSON.parse(readFileSync(path, 'utf8')) as AnySchema;
  return new Ajv2020({ allErrors: true, strict: true }).compile(schema);
}

function schemaErrors(validate: ReturnType<typeof compileSchema>, value: unknown): string[] {
  if (validate(value)) return [];
  return (validate.errors ?? []).map(
    (error) => `${error.instancePath || '/'} ${error.message ?? 'invalid'}`,
  );
}

function semanticCaseErrors(set: CalibrationSet): string[] {
  const errors: string[] = [];
  const byId = new Map<string, CalibrationCase>();
  for (const item of set.cases) {
    if (byId.has(item.id)) errors.push(`duplicate case id: ${item.id}`);
    byId.set(item.id, item);
  }
  for (const item of set.cases) {
    const refs = item.evidence.map((entry) => entry.ref);
    if (new Set(refs).size !== refs.length) errors.push(`duplicate evidence ref: ${item.id}`);
    const present = new Set(refs);
    const missing = item.criterion.evidenceRefs.filter((ref) => !present.has(ref));
    if (item.category === 'missing-evidence') {
      if (missing.length === 0)
        errors.push(`missing-evidence case has complete evidence: ${item.id}`);
    } else if (missing.length > 0) {
      errors.push(`evidence refs missing for ${item.id}: ${missing.join(', ')}`);
    }
    if (item.pairId !== undefined) {
      const pair = byId.get(item.pairId);
      if (!pair || pair.id === item.id || pair.pairId !== item.id) {
        errors.push(`pairId must mutually reference another case: ${item.id}`);
      }
    }
  }
  return errors;
}

function validateCalibrationSet(value: unknown): {
  set: CalibrationSet | null;
  errors: string[];
} {
  const errors = schemaErrors(compileSchema(calibrationSchemaPath), value);
  if (errors.length) return { set: null, errors };
  const set = value as CalibrationSet;
  const semantic = semanticCaseErrors(set);
  return semantic.length ? { set: null, errors: semantic } : { set, errors: [] };
}

export function readCalibrationSet(path: string): CalibrationSet {
  const { set, errors } = validateCalibrationSet(JSON.parse(readFileSync(path, 'utf8')));
  if (!set) throw new Error(`invalid calibration set ${path}: ${errors.join('; ')}`);
  return set;
}

function validateRubric(value: unknown): { rubric: JudgeRubric | null; errors: string[] } {
  const errors = schemaErrors(compileSchema(rubricSchemaPath), value);
  if (errors.length) return { rubric: null, errors };
  return { rubric: value as JudgeRubric, errors: [] };
}

export function readRubric(path: string): JudgeRubric {
  const { rubric, errors } = validateRubric(JSON.parse(readFileSync(path, 'utf8')));
  if (!rubric) throw new Error(`invalid judge rubric ${path}: ${errors.join('; ')}`);
  return rubric;
}

/** The calibration set must reference the rubric that owns the judge contract. */
export function verifyRubricBinding(set: CalibrationSet, rubric: JudgeRubric): string[] {
  const errors: string[] = [];
  if (set.rubricId !== rubric.rubricId) errors.push(`rubricId mismatch: ${set.rubricId}`);
  if (set.judgeId !== rubric.judgeId) errors.push(`judgeId mismatch: ${set.judgeId}`);
  return errors;
}
