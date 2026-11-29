import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AnySchema } from 'ajv';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { test } from 'vitest';
import {
  benchmarkMetrics,
  evaluateCorpus,
} from '../benchmarks/prompt-route/prompt-route-benchmark-evaluate.js';
import {
  repositoryRoot,
  runPromptRouteBenchmark,
  validateCorpusReferences,
} from '../benchmarks/prompt-route/prompt-route-benchmark-lib.js';
import type { PromptRouteCorpus } from '../benchmarks/prompt-route/prompt-route-benchmark-types.js';

const heldOutRelative = 'packages/evaluation/catalog/routing/prompt-route-corpus-held-out.v1.json';
const schemaRelative = 'packages/evaluation/catalog/routing/prompt-route-corpus.schema.json';

function readHeldOut(): PromptRouteCorpus {
  const bytes = readFileSync(join(repositoryRoot, heldOutRelative));
  const schema = JSON.parse(
    readFileSync(join(repositoryRoot, schemaRelative), 'utf8'),
  ) as AnySchema;
  const validate = new Ajv2020({ allErrors: true, strict: true }).compile(schema);
  const value = JSON.parse(bytes.toString('utf8')) as unknown;
  assert.ok(validate(value), `held-out corpus violates schema: ${JSON.stringify(validate.errors)}`);
  const corpus = value as PromptRouteCorpus;
  const ids = corpus.cases.map(({ id }) => id);
  assert.equal(new Set(ids).size, ids.length, 'held-out ids must be unique');
  validateCorpusReferences(
    corpus,
    join(repositoryRoot, 'template', 'skills', 'krx-harness', 'docs'),
  );
  return corpus;
}

const thresholdMetrics = [
  'actionTop1Accuracy',
  'topicRecall',
  'ambiguityPrecision',
  'ambiguityRecall',
  'ambiguityRate',
  'forbiddenActionCount',
  'ruleAdherenceRate',
  'reasoningModeExtraCount',
] as const;

test('held-out corpus covers long meta-review, nested quotation, multi-action and mixed language', () => {
  const corpus = readHeldOut();
  assert.ok(corpus.cases.length >= 8, `held-out size ${corpus.cases.length}`);
  const categories = new Set(corpus.cases.flatMap(({ categories }) => categories));
  for (const required of [
    'held-out',
    'long-meta-review',
    'nested-quotation',
    'multi-action',
    'mixed-language',
    'zh',
    'en',
    'mixed',
  ]) {
    assert.ok(categories.has(required), required);
  }
});

test('held-out corpus is disjoint from the original routing corpus', () => {
  const heldOut = readHeldOut();
  const original = JSON.parse(
    readFileSync(
      join(repositoryRoot, 'packages/evaluation/catalog/routing/prompt-route-corpus.v1.json'),
      'utf8',
    ),
  ) as PromptRouteCorpus;
  const originalQueries = new Set(original.cases.map(({ query }) => query));
  const originalIds = new Set(original.cases.map(({ id }) => id));
  for (const entry of heldOut.cases) {
    assert.ok(!originalQueries.has(entry.query), `held-out query overlaps original: ${entry.id}`);
    assert.ok(!originalIds.has(entry.id), `held-out id overlaps original: ${entry.id}`);
  }
});

test('original and held-out routing corpora are measured and reported separately', () => {
  const originalReport = runPromptRouteBenchmark();
  assert.equal(originalReport.result, 'passed');

  const heldOut = readHeldOut();
  const evaluation = evaluateCorpus(heldOut, repositoryRoot);
  const metrics = benchmarkMetrics(heldOut, evaluation);
  for (const name of thresholdMetrics) {
    assert.equal(metrics[name].passed, true, `held-out metric ${name} failed`);
  }

  // Separate report: the two corpora are never merged into one score.
  const separateReport = {
    original: {
      cases: originalReport.cases.length,
      actionTop1Accuracy: originalReport.metrics.actionTop1Accuracy.value,
      topicRecall: originalReport.metrics.topicRecall.value,
      ambiguityRate: originalReport.metrics.ambiguityRate.value,
      result: originalReport.result,
    },
    heldOut: {
      cases: heldOut.cases.length,
      actionTop1Accuracy: metrics.actionTop1Accuracy.value,
      topicRecall: metrics.topicRecall.value,
      ambiguityRate: metrics.ambiguityRate.value,
      result: thresholdMetrics.every((name) => metrics[name].passed) ? 'passed' : 'failed',
    },
  };
  assert.equal(separateReport.original.result, 'passed');
  assert.equal(separateReport.heldOut.result, 'passed');
  assert.notEqual(separateReport.original.cases, separateReport.heldOut.cases);
  assert.equal(metrics.forbiddenActionCount.value, 0);
  assert.equal(metrics.reasoningModeExtraCount.value, 0);
});
