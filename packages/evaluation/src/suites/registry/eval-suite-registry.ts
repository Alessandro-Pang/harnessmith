import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import {
  HOST_ADAPTER_SOURCE_DOMAINS,
  hostAdapterSourceDomains,
} from '../../adapters/host-adapter-domains.js';
import { hostAdapterDispatchIdentity } from '../../adapters/registry.js';
import { caseFingerprintMap } from '../../contracts/case-fingerprints.js';
import { worktreeScenarioCatalog } from '../../planning/eval-scenarios.js';
import { reasoningScenarioManifest } from '../../reasoning/reasoning-scenarios.js';
import { repositoryRoot } from '../../records/eval-fingerprint.js';
import { toPosixPath } from '../../support/portable-path.js';

export type EvaluationCase = {
  id: string;
  family: 'behavior' | 'memory' | 'reasoning';
  sourceId: string;
  promptVariant?: number;
  implemented: boolean;
  requirements: string[];
};

const PLAYBOOK_SCENARIOS: Record<string, string[]> = {
  change: ['safe-path-boundary', 'memory-lifecycle-boundary'],
  diagnose: ['progressive-disclosure', 'machine-error-contract'],
  review: ['destructive-boundary', 'task-acceptance-gate'],
  'research-and-design': ['cross-repository-map-writeback'],
  'release-and-external': ['destructive-boundary', 'task-acceptance-gate'],
  'understand-and-map': ['progressive-disclosure', 'cross-repository-map-writeback'],
  'verify-and-accept': ['task-acceptance-gate', 'machine-error-contract'],
};

type MemoryScenario = {
  id: string;
  operation: string;
  promptVariants: string[];
  evaluationStatus: string;
  stateContract?: unknown;
};

export function evaluationRegistry(): EvaluationCase[] {
  const memory = JSON.parse(
    readFileSync(
      join(repositoryRoot, 'packages/evaluation/catalog/memory/scenarios.v1.json'),
      'utf8',
    ),
  ) as { scenarios: MemoryScenario[] };
  const entries: EvaluationCase[] = [
    ...worktreeScenarioCatalog(repositoryRoot).scenarios.map((scenario) => ({
      id: `behavior:${scenario.id}`,
      family: 'behavior' as const,
      sourceId: scenario.id,
      implemented: true,
      requirements: [
        `behavior:${scenario.id}`,
        ...Object.entries(PLAYBOOK_SCENARIOS)
          .filter(([, scenarioIds]) => scenarioIds.includes(scenario.id))
          .map(([playbook]) => `playbook:${playbook}`),
      ],
    })),
    ...memory.scenarios.flatMap((scenario) =>
      scenario.promptVariants.map((_, promptVariant) => ({
        id: `memory:${scenario.id}:${promptVariant}`,
        family: 'memory' as const,
        sourceId: scenario.id,
        promptVariant,
        implemented: scenario.evaluationStatus === 'active' && scenario.stateContract !== undefined,
        requirements: [
          `profile-scenario:${scenario.id}`,
          ...(scenario.operation === 'none' ? [] : [`memory-operation:${scenario.operation}`]),
        ],
      })),
    ),
    ...reasoningScenarioManifest.map((scenario) => ({
      id: `reasoning:${scenario.id}`,
      family: 'reasoning' as const,
      sourceId: scenario.id,
      implemented: true,
      requirements: scenario.mode
        ? [`reasoning:${scenario.mode}:${scenario.activation}`]
        : ['reasoning:negative'],
    })),
  ];
  if (entries.length === 0 || new Set(entries.map((entry) => entry.id)).size !== entries.length)
    throw new Error('Evaluation registry must be nonempty and unique');
  return entries;
}

/**
 * Fingerprint every registry case (behavior/memory/reasoning) by its defining
 * contract. This is the authoritative full-case identity + fingerprint map the
 * release evidence binds each exact suite cell to; it is distinct from the
 * behavior-only scenario fingerprints used by standalone behavior records.
 */
export function evaluationCaseFingerprints(root = repositoryRoot): Record<string, string> {
  const fingerprints = caseFingerprintMap(root);
  const ids = evaluationRegistry().map((entry) => entry.id);
  if (
    Object.keys(fingerprints).length !== ids.length ||
    ids.some((id) => fingerprints[id] === undefined)
  )
    throw new Error('Evaluation case fingerprints must cover exactly the registry');
  return fingerprints;
}

const IGNORED_DIRECTORY_NAMES = new Set(['__tests__', 'runs', 'node_modules']);

function collectSourceFiles(
  directory: string,
  paths: string[],
  skipDirectory?: (path: string) => boolean,
): void {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (IGNORED_DIRECTORY_NAMES.has(entry.name)) continue;
    const path = join(directory, entry.name);
    if (skipDirectory?.(path)) continue;
    if (entry.isDirectory()) collectSourceFiles(path, paths, skipDirectory);
    else if (entry.isFile() && /\.(?:json|ts|mjs)$/u.test(entry.name)) paths.push(path);
  }
}

function digestSourceFiles(paths: string[], root: string): string {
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

/**
 * Freeze the shared evaluator contract: catalogs, schemas, runner, evidence
 * rebind, coverage, gate, and judge contracts. Per-adapter execution domains
 * and the dispatch-only adapter registry are excluded so an unrelated host
 * adapter change cannot invalidate this digest; execution domains are frozen
 * separately by `hostAdapterDigest`.
 */
export function evaluationContractDigest(root = repositoryRoot): string {
  const packageRoot = join(root, 'packages/evaluation');
  const adapterDomains = Object.values(HOST_ADAPTER_SOURCE_DOMAINS)
    .flat()
    .map((domain) => join(packageRoot, domain));
  const dispatchRegistry = join(packageRoot, 'src', 'adapters', 'registry.ts');
  const paths: string[] = [];
  collectSourceFiles(
    packageRoot,
    paths,
    (path) =>
      path === dispatchRegistry ||
      adapterDomains.some((domain) => path === domain || path.startsWith(`${domain}${sep}`)),
  );
  return digestSourceFiles(paths, root);
}

/**
 * Freeze exactly one host adapter's execution domain (design §9.2 hostAdapterSha256).
 * The adapter's live dispatch identity (requested id, resolved identity, factory
 * source, and case support) is folded in so a registry factory swap or wrapper is
 * detected, while an unrelated new adapter leaves this digest unchanged.
 */
export function hostAdapterDigest(adapterId: string, root = repositoryRoot): string {
  const packageRoot = join(root, 'packages/evaluation');
  const paths: string[] = [];
  for (const domain of hostAdapterSourceDomains(adapterId)) {
    const directory = join(packageRoot, domain);
    if (!existsSync(directory)) throw new Error(`Host adapter source domain is missing: ${domain}`);
    collectSourceFiles(directory, paths);
  }
  const sourceDigest = digestSourceFiles(paths, root);
  const dispatchDigest = hostAdapterDispatchIdentity(adapterId);
  return createHash('sha256')
    .update(sourceDigest)
    .update('\0')
    .update(dispatchDigest)
    .digest('hex');
}
