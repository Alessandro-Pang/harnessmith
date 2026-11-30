import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import * as nodePath from 'node:path';
import { dirname, join, relative, resolve } from 'node:path';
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
 * Platform-neutral containment: `candidate` must live inside `root`. Uses relative + isAbsolute
 * + `..` so it behaves identically on POSIX and Windows (a hardcoded `/` prefix silently skipped
 * every Windows local import, collapsing the evaluator closure to its seeds).
 */
export function isContainedPath(
  root: string,
  candidate: string,
  pathImpl: typeof nodePath = nodePath,
): boolean {
  const rel = pathImpl.relative(root, candidate);
  if (rel === '') return true;
  if (pathImpl.isAbsolute(rel)) return false;
  return rel !== '..' && !rel.startsWith(`..${pathImpl.sep}`);
}

/** Resolve a relative import specifier to one repo-local source file, or null when external. */
function resolveLocalImport(fromFile: string, specifier: string, root: string): string | null {
  if (!specifier.startsWith('.')) return null;
  const base = resolve(dirname(fromFile), specifier);
  const candidates = [
    base,
    base.replace(/\.js$/u, '.ts'),
    base.replace(/\.js$/u, '.mjs'),
    `${base}.ts`,
    `${base}.mjs`,
    `${base}.json`,
    join(base, 'index.ts'),
    join(base, 'index.mjs'),
  ];
  const resolvedRoot = resolve(root);
  for (const candidate of candidates) {
    if (!isContainedPath(resolvedRoot, candidate)) continue;
    if (candidate.split(nodePath.sep).includes('node_modules')) continue;
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  return null;
}

/** Static relative import/export-from/dynamic-import specifiers in one source file. */
function localImportSpecifiers(content: string): string[] {
  const specifiers: string[] = [];
  const patterns = [
    /(?:import|export)\s[^'"]*?from\s*['"]([^'"]+)['"]/gu,
    /import\s*['"]([^'"]+)['"]/gu,
    /import\s*\(\s*['"]([^'"]+)['"]\s*\)/gu,
  ];
  for (const pattern of patterns) {
    for (const match of content.matchAll(pattern)) {
      if (match[1]) specifiers.push(match[1]);
    }
  }
  return specifiers;
}

/**
 * Freeze the value evaluator itself: every scoring/contract source file under `src/value`, the
 * corpus and its schema, PLUS the full transitive closure of repo-local modules the evaluator
 * imports (bounded runner/host-process, Codex invocation/completion, the shared scenario runner,
 * support helpers and the candidate tarball reader). Any change in this closure invalidates all
 * four arms' evidence (T00-02/T08-04 contractChangePolicy); a digest that only covered `src/value`
 * would let a modified transport or tarball reader reuse stale evidence.
 */
export function valueEvaluatorContractSha256(root: string = valueRepositoryRoot): string {
  const seeds: string[] = [];
  const visit = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.name === '__tests__' || entry.name === 'runs') continue;
      const path = join(directory, entry.name);
      if (entry.isDirectory()) visit(path);
      else if (entry.isFile() && /\.(?:json|ts|mjs)$/u.test(entry.name)) seeds.push(path);
    }
  };
  visit(join(root, 'packages', 'evaluation', 'src', 'value'));
  for (const path of [VALUE_CORPUS_PATH, VALUE_SCHEMA_PATH]) seeds.push(join(root, path));

  const collected = new Set<string>();
  const queue = [...seeds];
  while (queue.length > 0) {
    const file = queue.pop() as string;
    if (collected.has(file)) continue;
    collected.add(file);
    if (!/\.(?:ts|mjs)$/u.test(file)) continue;
    const content = readFileSync(file, 'utf8');
    for (const specifier of localImportSpecifiers(content)) {
      const resolved = resolveLocalImport(file, specifier, root);
      if (resolved && !collected.has(resolved)) queue.push(resolved);
    }
  }

  const hash = createHash('sha256');
  const relativePaths = [...collected].map((path) => toPosixPath(relative(root, path))).sort();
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
