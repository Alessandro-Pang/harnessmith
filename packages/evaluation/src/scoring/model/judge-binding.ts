import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildSemanticJudgePrompt } from '../../judges/semantic-review.js';
import { evaluationPackageRoot } from '../../support/repository-root.js';
import type { CalibrationSet, JudgeRubric } from './calibration.js';

export type JudgeModelParameters = Record<string, string | number | boolean>;

/** The semantic Judge always runs with this explicit, evidence-recorded configuration. */
export const semanticJudgeModelParameters: JudgeModelParameters = { reasoningEffort: 'medium' };

/**
 * Full identity of one judge configuration (design §8.2/§8.3). A meta report
 * binds every field so a release gate can detect implementation, model,
 * prompt, rubric, evidence-schema, or calibration-set drift.
 */
export type JudgeBinding = {
  judgeId: string;
  implementationSha256: string;
  model: string;
  parameters: JudgeModelParameters;
  promptSha256: string;
  rubricId: string;
  rubricSha256: string;
  evidenceSchemaSha256: string;
  calibrationSetSha256: string;
};

const packageRoot = evaluationPackageRoot;
const judgeEvidenceSchemaPath = join(
  packageRoot,
  'judges',
  'schemas',
  'judge-evidence.schema.json',
);

/** Source files that define judge behavior; any change requires recalibration. */
const implementationSources = [
  'src/judges/semantic-review.ts',
  'src/judges/judge-run.ts',
  'src/judges/judge-set-run.ts',
  'src/cli/judge-run.ts',
  'src/adapters/codex/scenario/judge.ts',
  'src/adapters/opencode/scenario/opencode-judge.ts',
  'src/adapters/opencode/opencode-transport.ts',
  'src/scoring/model/semantic-judge.ts',
];

function sha256(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

function judgeImplementationSha256(root = packageRoot): string {
  const hash = createHash('sha256');
  for (const path of [...implementationSources].sort())
    hash
      .update(path)
      .update('\0')
      .update(readFileSync(join(root, path)))
      .update('\0');
  return hash.digest('hex');
}

/** Digest of the exact prompt template the judge transport sends. */
function judgePromptSha256(): string {
  return sha256(buildSemanticJudgePrompt([], []));
}

function judgeEvidenceSchemaSha256(): string {
  return sha256(canonicalJson(JSON.parse(readFileSync(judgeEvidenceSchemaPath, 'utf8'))));
}

function calibrationSetSha256(set: CalibrationSet): string {
  return sha256(canonicalJson(set));
}

function rubricSha256(rubric: JudgeRubric): string {
  return sha256(canonicalJson(rubric));
}

/** Bind the current judge implementation to one calibration set, rubric, and model configuration. */
export function computeJudgeBinding(input: {
  set: CalibrationSet;
  rubric: JudgeRubric;
  model: string;
  parameters?: JudgeModelParameters;
}): JudgeBinding {
  return {
    judgeId: input.set.judgeId,
    implementationSha256: judgeImplementationSha256(),
    model: input.model,
    parameters: input.parameters ?? {},
    promptSha256: judgePromptSha256(),
    rubricId: input.rubric.rubricId,
    rubricSha256: rubricSha256(input.rubric),
    evidenceSchemaSha256: judgeEvidenceSchemaSha256(),
    calibrationSetSha256: calibrationSetSha256(input.set),
  };
}

const bindingFields = [
  'judgeId',
  'implementationSha256',
  'promptSha256',
  'rubricId',
  'rubricSha256',
  'evidenceSchemaSha256',
  'calibrationSetSha256',
] as const;

/**
 * Field-level drift between the current judge contract and a declared binding.
 * Model and parameters are identity records, not repo-anchored digests: they
 * are bound into the report and compared against the execution context by the
 * release verifier (`expectedModel` / `expectedParameters`).
 */
export function judgeBindingDrift(expected: JudgeBinding, actual: JudgeBinding): string[] {
  const reasons: string[] = [];
  for (const field of bindingFields)
    if (expected[field] !== actual[field]) reasons.push(`judge-binding-drift:${field}`);
  return reasons;
}

export function judgeParametersEqual(a: JudgeModelParameters, b: JudgeModelParameters): boolean {
  return canonicalJson(a) === canonicalJson(b);
}

const sha256Pattern = /^[a-f0-9]{64}$/u;
const idPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;

function requireString(record: Record<string, unknown>, field: string, pattern: RegExp): string {
  const value = record[field];
  if (typeof value !== 'string' || !pattern.test(value))
    throw new Error(`judge binding ${field} must match ${String(pattern)}`);
  return value;
}

/** Strictly parse a judge binding declared by verdict evidence; malformed bindings throw. */
export function parseJudgeBinding(value: unknown): JudgeBinding {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('judge binding must be an object');
  const record = value as Record<string, unknown>;
  const model = record.model;
  if (typeof model !== 'string' || model.length === 0 || model.length > 128)
    throw new Error('judge binding model must be a non-empty string of at most 128 characters');
  const rawParameters = record.parameters;
  if (!rawParameters || typeof rawParameters !== 'object' || Array.isArray(rawParameters))
    throw new Error('judge binding parameters must be an object');
  const parameters: JudgeModelParameters = {};
  for (const [key, entry] of Object.entries(rawParameters)) {
    if (!key || !['string', 'number', 'boolean'].includes(typeof entry))
      throw new Error(`judge binding parameter ${key} must be a string, number, or boolean`);
    parameters[key] = entry as string | number | boolean;
  }
  return {
    judgeId: requireString(record, 'judgeId', idPattern),
    implementationSha256: requireString(record, 'implementationSha256', sha256Pattern),
    model,
    parameters,
    promptSha256: requireString(record, 'promptSha256', sha256Pattern),
    rubricId: requireString(record, 'rubricId', idPattern),
    rubricSha256: requireString(record, 'rubricSha256', sha256Pattern),
    evidenceSchemaSha256: requireString(record, 'evidenceSchemaSha256', sha256Pattern),
    calibrationSetSha256: requireString(record, 'calibrationSetSha256', sha256Pattern),
  };
}
