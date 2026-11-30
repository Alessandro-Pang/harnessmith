import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { toPosixPath } from '../../support/portable-path.js';
import { repositoryRoot } from '../../support/repository-root.js';
import type { ValueCell, ValueCorpus } from './value-contract-types.js';

export const valueRepositoryRoot = repositoryRoot;

const VALUE_CORPUS_PATH = 'packages/evaluation/catalog/value/value-corpus.v1.json';
const VALUE_SCHEMA_PATH = 'packages/evaluation/catalog/value/value-corpus.schema.json';

export function sha256Hex(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}

/** Stable canonical JSON: object keys sorted recursively so digests never depend on key order. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => left.localeCompare(right));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export function cellContractSha256(cell: ValueCell): string {
  return sha256Hex(canonicalJson(cell));
}

/** Fingerprint of a borrowed correctness scenario; setup/prompt drift must invalidate value evidence. */
export function scenarioContractSha256(scenario: {
  id: string;
  prompt: string;
  setup: unknown;
  pass: unknown;
  forbidden: unknown;
}): string {
  return sha256Hex(canonicalJson(scenario));
}

export function borrowedScenarioSha256(
  cell: ValueCell,
  root: string = valueRepositoryRoot,
): string | null {
  if (cell.input.kind !== 'scenario-ref') return null;
  const catalog = JSON.parse(
    readFileSync(join(root, 'packages/evaluation/catalog/behavior/scenarios.v1.json'), 'utf8'),
  ) as {
    scenarios: { id: string; prompt: string; setup: unknown; pass: unknown; forbidden: unknown }[];
  };
  const scenario = catalog.scenarios.find(
    (item) => item.id === (cell.input as { scenarioId: string }).scenarioId,
  );
  if (!scenario)
    throw new Error(`Value cell ${cell.id} references unknown scenario ${cell.input.scenarioId}`);
  return scenarioContractSha256(scenario);
}

/** Cell digest binds the cell contract plus any borrowed scenario fingerprint. */
export function valueCellDigest(cell: ValueCell, scenarioSha256: string | null): string {
  return sha256Hex(`${cellContractSha256(cell)}:${scenarioSha256 ?? 'no-borrowed-scenario'}`);
}

/**
 * Freeze the value evaluator itself: every scoring/contract source file plus the corpus and its
 * schema. Any change here invalidates all four arms' evidence (T00-02/T08-04 contractChangePolicy).
 */
export function valueEvaluatorContractSha256(root: string = valueRepositoryRoot): string {
  const paths: string[] = [];
  const visit = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.name === '__tests__' || entry.name === 'runs') continue;
      const path = join(directory, entry.name);
      if (entry.isDirectory()) visit(path);
      else if (entry.isFile() && /\.(?:json|ts|mjs)$/u.test(entry.name)) paths.push(path);
    }
  };
  visit(join(root, 'packages', 'evaluation', 'src', 'value'));
  for (const path of [VALUE_CORPUS_PATH, VALUE_SCHEMA_PATH]) paths.push(join(root, path));
  const hash = createHash('sha256');
  const relativePaths = paths.map((path) => toPosixPath(relative(root, path))).sort();
  for (const path of relativePaths) {
    hash
      .update(path)
      .update('\0')
      .update(readFileSync(join(root, path)))
      .update('\0');
  }
  return hash.digest('hex');
}

export interface ValueContract {
  corpus: ValueCorpus;
  corpusDigest: string;
  evaluatorContractSha256: string;
  cellDigests: Map<string, string>;
}

export function loadValueContract(root: string = valueRepositoryRoot): ValueContract {
  const corpusRaw = readFileSync(join(root, VALUE_CORPUS_PATH));
  const schema = JSON.parse(readFileSync(join(root, VALUE_SCHEMA_PATH), 'utf8')) as Record<
    string,
    unknown
  >;
  const corpus = JSON.parse(corpusRaw.toString('utf8')) as ValueCorpus;
  const ajv = new Ajv2020({ allErrors: true, strict: true });
  const validate = ajv.compile(schema);
  if (!validate(corpus)) {
    throw new Error(`Value corpus violates its schema: ${JSON.stringify(validate.errors)}`);
  }
  if (corpus.contractKind !== 'value')
    throw new Error('Value contract must stay contractKind=value');
  const cellDigests = new Map(
    corpus.cells.map((cell) => [
      cell.id,
      valueCellDigest(cell, borrowedScenarioSha256(cell, root)),
    ]),
  );
  return {
    corpus,
    corpusDigest: sha256Hex(corpusRaw),
    evaluatorContractSha256: valueEvaluatorContractSha256(root),
    cellDigests,
  };
}
