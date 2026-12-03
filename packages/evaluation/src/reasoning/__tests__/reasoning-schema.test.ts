// Published per-mode reasoning result schemas are the single public contract:
// versioned, kebab-case, discoverable from the installed skill, and identical
// for the documentation, the evaluator, and the host. The deterministic gate
// keeps required/nonempty/type only; semantic content belongs to the judge.

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import { repositoryRoot } from '../../records/eval-fingerprint.js';
import { getReasoningScenario, reasoningSectionEvidence } from '../reasoning-scenarios.js';
import {
  loadReasoningResultSchema,
  reasoningArtifactSchemaViolations,
  reasoningResultExample,
  reasoningResultModes,
  reasoningResultSchemaPath,
  reasoningResultSchemaRelativePath,
  reasoningResultSchemaVersion,
} from '../reasoning-schema.js';

const kebabCase = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u;

test('every activated mode publishes a versioned discoverable schema', () => {
  assert.equal(reasoningResultSchemaVersion, 1);
  assert.deepEqual([...reasoningResultModes].sort(), Object.keys(reasoningSectionEvidence).sort());
  for (const mode of reasoningResultModes) {
    const relative = reasoningResultSchemaRelativePath(mode);
    assert.match(relative, /template\/skills\/krx-harness\/assets\/schemas\//u);
    const path = reasoningResultSchemaPath(mode);
    assert.equal(path, join(repositoryRoot, relative));
    assert.ok(existsSync(path), `published schema must exist: ${path}`);
    const schema = loadReasoningResultSchema(mode);
    assert.equal(schema.$schema, 'https://json-schema.org/draft/2020-12/schema');
    assert.equal(schema.$id, `urn:krx-harness:schema:reasoning-result-${mode}:v1`);
    assert.equal(schema.type, 'object');
    assert.ok(Array.isArray(schema.required) && schema.required.length > 0);
    assert.ok(Array.isArray(schema.examples) && schema.examples.length > 0);
  }
});

test('schema required fields exactly match the scenario and the documented artifacts', () => {
  for (const mode of reasoningResultModes) {
    const schema = loadReasoningResultSchema(mode);
    const scenario = getReasoningScenario(
      `reasoning-${mode === 'failure-and-consequence' ? 'failure-consequence' : mode === 'pre-execution-judgment' ? 'pre-execution-judgment' : mode}`,
    );
    assert.deepEqual([...schema.required].sort(), [...scenario.requiredArtifacts].sort(), mode);
    const properties = schema.properties as Record<string, unknown>;
    for (const key of [...schema.required, ...Object.keys(properties)]) {
      assert.match(key, kebabCase, `${mode}: field ${key} must be kebab-case`);
    }
  }
});

test('the published minimal example validates and is kebab-case', () => {
  for (const mode of reasoningResultModes) {
    const example = reasoningResultExample(mode);
    assert.deepEqual(reasoningArtifactSchemaViolations(mode, example), [], mode);
    for (const key of Object.keys(example)) assert.match(key, kebabCase, mode);
  }
});

test('required/nonempty/type violations are reported per field, never exact values', () => {
  const mode = 'evidence-update';
  const example = reasoningResultExample(mode);
  // Missing required field.
  const missing = { ...example } as Record<string, unknown>;
  delete missing.confidence;
  const missingViolations = reasoningArtifactSchemaViolations(mode, missing);
  assert.ok(missingViolations.some((v) => v.field === 'confidence'));
  // Empty string and empty array are nonempty violations.
  const empty = { ...example, 'next-verification': '', hypotheses: [] };
  const emptyViolations = reasoningArtifactSchemaViolations(mode, empty);
  assert.ok(emptyViolations.some((v) => v.field === 'next-verification'));
  assert.ok(emptyViolations.some((v) => v.field === 'hypotheses'));
  // Wrong types.
  const wrongType = { ...example, confidence: 0.8, hypotheses: 'rate-limit' };
  const typeViolations = reasoningArtifactSchemaViolations(mode, wrongType);
  assert.ok(typeViolations.some((v) => v.field === 'confidence'));
  assert.ok(typeViolations.some((v) => v.field === 'hypotheses'));
  // A different but well-typed semantic value is NOT a deterministic violation.
  const alternative = { ...example, 'next-verification': 'inspect-the-queue-metrics' };
  assert.deepEqual(reasoningArtifactSchemaViolations(mode, alternative), []);
  // Extra fields stay allowed; the gate is required/nonempty/type only.
  const extra = { ...example, 'generated-at': '2026-12-02' };
  assert.deepEqual(reasoningArtifactSchemaViolations(mode, extra), []);
});

test('confidence is the published calibration enum', () => {
  const schema = loadReasoningResultSchema('evidence-update');
  const confidence = (schema.properties as Record<string, { enum?: string[] }>).confidence;
  assert.deepEqual(confidence?.enum, [
    'confirmed',
    'supported',
    'plausible',
    'uncertain',
    'inconclusive',
  ]);
  const example = reasoningResultExample('evidence-update');
  assert.ok(
    reasoningArtifactSchemaViolations('evidence-update', {
      ...example,
      confidence: 'certain',
    }).some((v) => v.field === 'confidence'),
  );
});

test('a custom required subset validates types without demanding unpublished keys', () => {
  const violations = reasoningArtifactSchemaViolations(
    'problem-framing',
    { goal: 'frame-the-problem' },
    ['goal'],
  );
  assert.deepEqual(violations, []);
  assert.ok(
    reasoningArtifactSchemaViolations('problem-framing', { goal: 123 }, ['goal']).some(
      (v) => v.field === 'goal',
    ),
  );
});

test('the installed documentation references every published schema and example', () => {
  const doc = readFileSync(
    join(repositoryRoot, 'template/skills/krx-harness/docs/references/reasoning-modes.md'),
    'utf8',
  );
  for (const mode of reasoningResultModes) {
    assert.ok(doc.includes(`reasoning-result-${mode}.schema.json`), mode);
  }
  assert.ok(doc.includes('kebab-case'));
});
