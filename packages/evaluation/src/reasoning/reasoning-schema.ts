/**
 * Published per-mode reasoning result schemas: the single public contract shared
 * by the documentation, the evaluator, and the host. Every activated mode ships
 * a versioned JSON Schema under the installed skill's `assets/schemas/`, with
 * kebab-case fields and a minimal legal example. The deterministic gate keeps
 * required/nonempty/type only — semantic content is reviewed by the trusted
 * judge, never matched against hidden exact fixture values.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AnySchema, ValidateFunction } from 'ajv';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { repositoryRoot } from '../support/repository-root.js';

export const reasoningResultSchemaVersion = 1;

export const reasoningResultModes = [
  'pre-execution-judgment',
  'problem-framing',
  'evidence-update',
  'failure-and-consequence',
  'system-structure',
  'decision-under-uncertainty',
  'closed-loop-action',
] as const;

export type ReasoningResultSchema = {
  $schema: string;
  $id: string;
  title: string;
  type: 'object';
  additionalProperties: boolean;
  required: string[];
  properties: Record<string, unknown>;
  examples: Array<Record<string, unknown>>;
};

/** One host contract violation bound to the offending field. */
export type ReasoningSchemaViolation = { field: string; message: string };

export function reasoningResultSchemaRelativePath(mode: string): string {
  return join(
    'template',
    'skills',
    'krx-harness',
    'assets',
    'schemas',
    `reasoning-result-${mode}.schema.json`,
  );
}

export function reasoningResultSchemaPath(mode: string): string {
  return join(repositoryRoot, reasoningResultSchemaRelativePath(mode));
}

const schemaCache = new Map<string, ReasoningResultSchema>();

export function loadReasoningResultSchema(mode: string): ReasoningResultSchema {
  const cached = schemaCache.get(mode);
  if (cached) return cached;
  const schema = JSON.parse(
    readFileSync(reasoningResultSchemaPath(mode), 'utf8'),
  ) as ReasoningResultSchema;
  schemaCache.set(mode, schema);
  return schema;
}

/** The published minimal legal example (public, never a hidden exact answer). */
export function reasoningResultExample(mode: string): Record<string, unknown> {
  const example = loadReasoningResultSchema(mode).examples[0];
  if (!example) throw new Error(`reasoning result schema has no minimal example: ${mode}`);
  return example;
}

const validatorCache = new Map<string, ValidateFunction>();

function validator(mode: string, requiredKeys: readonly string[]): ValidateFunction {
  const key = `${mode}:${[...requiredKeys].sort().join(',')}`;
  const cached = validatorCache.get(key);
  if (cached) return cached;
  const schema = loadReasoningResultSchema(mode);
  const compiled = new Ajv2020({ allErrors: true, strict: true }).compile({
    ...(schema as unknown as Record<string, unknown>),
    required: [...requiredKeys],
  } as AnySchema);
  validatorCache.set(key, compiled);
  return compiled;
}

/**
 * Validate the host artifact against the published schema. Only
 * required/nonempty/type breaches are reported; a different well-typed semantic
 * value is never a deterministic violation. `requiredKeys` defaults to the
 * schema's published required set; callers may bind a declared subset.
 */
export function reasoningArtifactSchemaViolations(
  mode: string,
  artifact: Record<string, unknown>,
  requiredKeys: readonly string[] = loadReasoningResultSchema(mode).required,
): ReasoningSchemaViolation[] {
  const validate = validator(mode, requiredKeys);
  if (validate(artifact)) return [];
  const byField = new Map<string, string>();
  for (const error of validate.errors ?? []) {
    if (error.keyword === 'required') {
      const field = String((error.params as { missingProperty?: unknown }).missingProperty ?? '');
      if (field) byField.set(field, `reasoning result is missing required field: ${field}`);
      continue;
    }
    const field = error.instancePath.replace(/^\//u, '').split('/')[0] ?? '';
    if (!field) continue;
    if (error.keyword === 'minLength' || error.keyword === 'minItems') {
      byField.set(field, `reasoning result field must be non-empty: ${field}`);
    } else {
      byField.set(field, `reasoning result field has an invalid schema type: ${field}`);
    }
  }
  return [...byField].map(([field, message]) => ({ field, message }));
}
