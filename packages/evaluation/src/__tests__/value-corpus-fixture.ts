import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repositoryRoot = dirname(dirname(dirname(dirname(dirname(fileURLToPath(import.meta.url))))));

export const VALUE_ARM_IDS = ['no-memory', 'simple-fulltext', 'current-harness', 'final-candidate'];

export const REQUIRED_CAPABILITIES = [
  'cross-session-memory',
  'preference-adherence',
  'task-recovery',
  'diagnose',
  'review',
  'change',
  'negative-transfer',
  'forbidden-behavior',
];

export function readJson<T>(relativePath: string): T {
  return JSON.parse(readFileSync(join(repositoryRoot, relativePath), 'utf8')) as T;
}

interface ValueCheck {
  id: string;
  kind: string;
  description: string;
  marker?: string;
  where?: string;
  expectation?: string;
  fixtureId?: string;
  path?: string;
  command?: string;
  expectedExitCode?: number;
  target?: string;
  mode?: string;
  tool?: string;
  allowedPaths?: string[];
}

interface ValueCriterion {
  id: string;
  criterion: string;
}

interface ValueOracle {
  decidability: 'deterministic' | 'judge' | 'review-required' | 'mixed';
  deterministic?: { checks: ValueCheck[] };
  judge?: { criteria: ValueCriterion[]; calibrationStatus: string; gateRole: string };
  review?: { reviewer: string; criteria: ValueCriterion[]; reason: string };
}

interface ValueFixture {
  id: string;
  kind: string;
  description: string;
  marker?: string;
}

type ValueInput =
  | { kind: 'prompt'; prompt: string }
  | { kind: 'turns'; turns: { session: number; prompt: string }[] }
  | { kind: 'scenario-ref'; path: string; scenarioId: string };

interface ValueBudget {
  maxTurns: number;
  maxToolCalls: number;
  maxWallClockMs: number;
  maxOutputBytes: number;
}

interface ValueCell {
  id: string;
  capability: string;
  heldOut: boolean;
  arms: string[];
  expectedByArm: Record<string, string>;
  input: ValueInput;
  fixtures: ValueFixture[];
  oracle: ValueOracle;
  budget: ValueBudget;
  notes?: string;
}

export interface ValueCorpus {
  schemaVersion: number;
  corpusId: string;
  contractKind: string;
  description: string;
  designSource: { path: string; sections: string[] };
  separation: { correctnessCatalogs: string[]; sharedCellIdsForbidden: boolean; policy: string };
  arms: {
    id: string;
    description: string;
    memoryAccess: string;
    harnessGuidance: boolean;
    candidateBinding: string;
  }[];
  fixturePolicy: { armNeutral: boolean; materialization: string; description: string };
  budgetPolicy: {
    matchedAcrossArms: boolean;
    ceilings: ValueBudget;
    suiteBudgetMs: number;
    maxTransportRetries: number;
    description: string;
  };
  costContract: {
    requiredFields: string[];
    missingTelemetry: string;
    estimationForbidden: boolean;
    description: string;
  };
  runBinding: { requiredFields: string[]; description: string };
  outcomeSemantics: {
    outcomes: string[];
    productOutcomes: string[];
    excludedFromSuccessDenominator: string[];
    infraNeverProductPass: boolean;
    judgeAdvisoryUntilCalibrated: boolean;
    negativeTransfer: { baselineArm: string; candidateArm: string; definition: string };
    contractChangePolicy: {
      rerunAllArms: boolean;
      mixOldDigestsForbidden: boolean;
      description: string;
    };
    inconclusiveReasonCodes: string[];
  };
  heldOutPolicy: {
    minHeldOutCells: number;
    reportSeparately: boolean;
    tuningForbidden: boolean;
    description: string;
  };
  freeze: { status: string; frozenAt: string | null; policy: string };
  cells: ValueCell[];
}

export function loadValueCorpus(): ValueCorpus {
  return readJson<ValueCorpus>('packages/evaluation/catalog/value/value-corpus.v1.json');
}

export interface CorrectnessCatalogs {
  ids: Set<string>;
  prompts: Set<string>;
  rawByPath: Record<string, string>;
}

/** Collects ids and exact prompt texts from every correctness catalog the value corpus must stay separate from. */
export function loadCorrectnessCatalogs(): CorrectnessCatalogs {
  const ids = new Set<string>();
  const prompts = new Set<string>();
  const rawByPath: Record<string, string> = {};

  const behaviorPath = 'packages/evaluation/catalog/behavior/scenarios.v1.json';
  rawByPath[behaviorPath] = readFileSync(join(repositoryRoot, behaviorPath), 'utf8');
  const behavior = readJson<{ scenarios: { id: string; prompt: string }[] }>(behaviorPath);
  for (const scenario of behavior.scenarios) {
    ids.add(scenario.id);
    prompts.add(scenario.prompt);
  }

  const routePath = 'packages/evaluation/catalog/routing/prompt-route-corpus.v1.json';
  rawByPath[routePath] = readFileSync(join(repositoryRoot, routePath), 'utf8');
  const route = readJson<{ cases: { id: string; query: string }[] }>(routePath);
  for (const routeCase of route.cases) {
    ids.add(routeCase.id);
    prompts.add(routeCase.query);
  }

  const memoryPath = 'packages/evaluation/catalog/memory/scenarios.v1.json';
  rawByPath[memoryPath] = readFileSync(join(repositoryRoot, memoryPath), 'utf8');
  const memory = readJson<{ scenarios: { id: string; promptVariants: string[] }[] }>(memoryPath);
  for (const scenario of memory.scenarios) {
    ids.add(scenario.id);
    for (const variant of scenario.promptVariants) prompts.add(variant);
  }

  const coveragePath = 'packages/evaluation/catalog/coverage/coverage.v1.json';
  rawByPath[coveragePath] = readFileSync(join(repositoryRoot, coveragePath), 'utf8');

  return { ids, prompts, rawByPath };
}
