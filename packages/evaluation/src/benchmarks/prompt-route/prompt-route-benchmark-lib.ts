import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadDocumentationManifest } from '@kyrbis/krx/internal/docs-routing-manifest';
import type { AnySchema } from 'ajv';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { benchmarkMetrics, evaluateCorpus } from './prompt-route-benchmark-evaluate.js';
import type {
  PromptRouteBenchmarkComparison,
  PromptRouteBenchmarkReport,
  PromptRouteCorpus,
} from './prompt-route-benchmark-types.js';
import { rulesSources } from './prompt-route-sources.js';

export const repositoryRoot = dirname(
  dirname(dirname(dirname(dirname(dirname(fileURLToPath(import.meta.url)))))),
);
const corpusRelative = 'packages/evaluation/catalog/routing/prompt-route-corpus.v1.json';
const schemaRelative = 'packages/evaluation/catalog/routing/prompt-route-corpus.schema.json';
const candidateSources = [
  ...rulesSources,
  'packages/krx/src/lib/documentation/docs-routing.ts',
  'packages/krx/src/lib/documentation/docs-routing-manifest.ts',
  'packages/krx/src/lib/documentation/docs-routing-matching.ts',
  'packages/krx/src/lib/documentation/docs-routing-selection.ts',
  'packages/krx/src/lib/documentation/docs-routing-types.ts',
  'packages/krx/src/lib/routing/response-language.ts',
] as const;

function sha256(value: string | Buffer): string {
  return `sha256:${createHash('sha256').update(value).digest('hex')}`;
}

function fingerprint(paths: readonly string[]): string {
  const hash = createHash('sha256');
  for (const path of [...paths].sort()) {
    hash
      .update(path)
      .update('\0')
      .update(readFileSync(join(repositoryRoot, path)))
      .update('\0');
  }
  return `sha256:${hash.digest('hex')}`;
}

function readCorpus(): { corpus: PromptRouteCorpus; bytes: Buffer } {
  const bytes = readFileSync(join(repositoryRoot, corpusRelative));
  const schema = JSON.parse(
    readFileSync(join(repositoryRoot, schemaRelative), 'utf8'),
  ) as AnySchema;
  const validate = new Ajv2020({ allErrors: true, strict: true }).compile(schema);
  const value = JSON.parse(bytes.toString('utf8')) as unknown;
  if (!validate(value)) {
    throw new Error(`Prompt route corpus violates schema: ${JSON.stringify(validate.errors)}`);
  }
  const corpus = value as PromptRouteCorpus;
  const ids = corpus.cases.map(({ id }) => id);
  if (new Set(ids).size !== ids.length) throw new Error('Prompt route corpus ids must be unique');
  validateCorpusReferences(
    corpus,
    join(repositoryRoot, 'template', 'skills', 'krx-harness', 'docs'),
  );
  return { corpus, bytes };
}

/**
 * Check that expected route names in a corpus are backed by the current
 * documentation manifest. Without this semantic check a typo in the corpus
 * could make a route regression invisible while the benchmark still passes.
 */
interface CorpusReferenceSets {
  playbooks: Set<string>;
  supporting: Set<string>;
  reasoningModes: Set<string>;
}

function corpusReferenceSets(docsRoot: string): CorpusReferenceSets {
  const { entries } = loadDocumentationManifest(docsRoot);
  const playbooks = new Set<string>();
  const supporting = new Set<string>();
  const reasoningModes = new Set<string>();
  for (const [name, entry] of Object.entries(entries)) {
    if (entry.kind === 'playbook') playbooks.add(name);
    if (entry.kind === 'topic' || entry.kind === 'standard') supporting.add(name);
    if (Array.isArray(entry.activationRules)) {
      for (const rule of entry.activationRules) {
        if (rule && typeof rule === 'object' && 'mode' in rule && typeof rule.mode === 'string') {
          reasoningModes.add(rule.mode);
        }
      }
    }
  }
  return { playbooks, supporting, reasoningModes };
}

function validateCorpusCaseReferences(
  entry: PromptRouteCorpus['cases'][number],
  references: CorpusReferenceSets,
): void {
  const { playbooks, supporting, reasoningModes } = references;
  const expected = entry.expected;
  if (expected.top1 !== null && !playbooks.has(expected.top1)) {
    throw new Error(
      `Prompt route corpus case ${entry.id} references unknown playbook: ${expected.top1}`,
    );
  }
  for (const name of expected.forbiddenPlaybooks) {
    if (!playbooks.has(name)) {
      throw new Error(
        `Prompt route corpus case ${entry.id} references unknown forbidden playbook: ${name}`,
      );
    }
  }
  for (const name of expected.topics) {
    if (!supporting.has(name)) {
      throw new Error(`Prompt route corpus case ${entry.id} references unknown topic: ${name}`);
    }
  }
  for (const mode of expected.reasoningModes ?? []) {
    if (!reasoningModes.has(mode)) {
      throw new Error(
        `Prompt route corpus case ${entry.id} references unknown reasoning mode: ${mode}`,
      );
    }
  }
  if (expected.status !== 'matched' && expected.top1 !== null) {
    throw new Error(
      `Prompt route corpus case ${entry.id} must not define top1 for ${expected.status} status`,
    );
  }
}

export function validateCorpusReferences(corpus: PromptRouteCorpus, docsRoot: string): void {
  const references = corpusReferenceSets(docsRoot);
  for (const entry of corpus.cases) {
    validateCorpusCaseReferences(entry, references);
  }
}

export function runPromptRouteBenchmark(): PromptRouteBenchmarkReport {
  const { corpus, bytes } = readCorpus();
  const evaluation = evaluateCorpus(corpus, repositoryRoot);
  const metrics = benchmarkMetrics(corpus, evaluation);
  const thresholdMetrics = [
    metrics.actionTop1Accuracy,
    metrics.topicRecall,
    metrics.ambiguityPrecision,
    metrics.ambiguityRecall,
    metrics.ambiguityRate,
    metrics.forbiddenActionCount,
    metrics.ruleAdherenceRate,
    metrics.reasoningModeExtraCount,
  ];
  return {
    version: 1,
    schema: 'urn:kyrbis:prompt-route-benchmark:v1',
    result: thresholdMetrics.every(({ passed }) => passed) ? 'passed' : 'failed',
    sourceOfTruth: false,
    hostProof: false,
    corpusDigest: sha256(bytes),
    inputDigest: sha256(JSON.stringify(corpus.cases.map(({ id, query }) => ({ id, query })))),
    rulesFingerprint: fingerprint(rulesSources),
    candidateDigest: fingerprint(candidateSources),
    provenance: {
      runner: 'packages/evaluation/src/benchmarks/prompt-route/prompt-route-benchmark.ts',
      corpus: corpusRelative,
      layer: 'deterministic-router',
    },
    layers: {
      deterministicRouter: { status: 'measured', cases: evaluation.cases.length },
      mockEvaluator: { status: 'not-provided' },
      evaluator: { status: 'not-provided' },
      realHost: { status: 'not-provided' },
    },
    metrics,
    auditSamples: {
      falsePositiveGuards: corpus.cases
        .filter(({ categories }) => categories.includes('false-positive-guard'))
        .map(({ id }) => id),
      falseNegativeGuards: corpus.cases
        .filter(({ categories }) => categories.includes('false-negative-guard'))
        .map(({ id }) => id),
    },
    cases: evaluation.cases,
  };
}

const comparableMetrics = [
  'actionTop1Accuracy',
  'topicRecall',
  'ambiguityPrecision',
  'ambiguityRecall',
  'ambiguityRate',
  'forbiddenActionCount',
  'ruleAdherenceRate',
  'reasoningModeExtraCount',
] as const;

export function comparePromptRouteBenchmarks(
  candidate: PromptRouteBenchmarkReport,
  baseline: PromptRouteBenchmarkReport,
): PromptRouteBenchmarkComparison {
  if (
    candidate.corpusDigest !== baseline.corpusDigest ||
    candidate.inputDigest !== baseline.inputDigest
  ) {
    throw new Error('Prompt route benchmark comparison requires the same corpus inputs');
  }
  return {
    version: 1,
    sameInput: true,
    baselineCandidateDigest: baseline.candidateDigest,
    candidateDigest: candidate.candidateDigest,
    metricDeltas: Object.fromEntries(
      comparableMetrics.map((name) => [
        name,
        candidate.metrics[name].value - baseline.metrics[name].value,
      ]),
    ),
  };
}
