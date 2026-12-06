/**
 * Host-neutral Memory scenario catalog parser. Prompts are never rewritten here;
 * the shared catalog supplies scenario fixtures and prompt variants unchanged to
 * every Host adapter. Fail-closed on malformed fixtures and contracts.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { MemoryContractKind } from '../contract/memory-contract-shared.js';
import type { MemoryContract } from '../contract/memory-contract-verifier.js';
import type { ExpectedMemoryDecision } from '../state/memory-state-verifier.js';

export type MemoryAction =
  | 'created'
  | 'updated'
  | 'unchanged'
  | 'no-change'
  | 'proposed'
  | 'blocked';

export interface MemoryScenario {
  id: string;
  scope: string;
  expectedDecision: ExpectedMemoryDecision;
  expectedAction: MemoryAction | 'none';
  evaluationStatus?: string;
  evaluationReason?: string;
  promptVariants: string[];
  setup: { globalMemory: string; projectMemory: string; taskCount: number };
  operation?: string;
  stateContract?: MemoryContract;
}

const decisions = new Set<string>(['write', 'no-write', 'proposed', 'blocked']);
const actions = new Set<string>([
  'created',
  'updated',
  'unchanged',
  'no-change',
  'proposed',
  'blocked',
]);
const contractKinds = new Set<string>([
  'profile-create',
  'profile-update',
  'profile-forget',
  'profile-control',
  'project-input-create',
  'project-input-idempotent',
  'typed-operation',
  'typed-report',
  'no-write',
]);

type JsonRecord = Record<string, unknown>;

function record(value: unknown): JsonRecord | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as JsonRecord) : null;
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function readContract(value: unknown): MemoryContract | undefined {
  if (value === undefined || value === null) return undefined;
  const item = record(value);
  if (!item || typeof item.kind !== 'string' || !contractKinds.has(item.kind)) {
    throw new Error('Invalid Memory scenario stateContract');
  }
  for (const key of ['key', 'operation', 'trigger']) {
    if (item[key] !== undefined && typeof item[key] !== 'string') {
      throw new Error(`Invalid Memory scenario contract ${key}`);
    }
  }
  if (item.deterministic !== undefined && typeof item.deterministic !== 'boolean') {
    throw new Error('Invalid Memory scenario contract deterministic flag');
  }
  let expectedKeys: string[] | undefined;
  if (item.expectedKeys !== undefined) {
    if (
      item.kind !== 'profile-create' ||
      !Array.isArray(item.expectedKeys) ||
      item.expectedKeys.length === 0 ||
      !item.expectedKeys.every((key) => typeof key === 'string' && key.length > 0) ||
      new Set(item.expectedKeys).size !== item.expectedKeys.length
    ) {
      throw new Error('Invalid Memory scenario contract expectedKeys');
    }
    expectedKeys = item.expectedKeys as string[];
  }
  const key = optionalString(item.key);
  const operation = optionalString(item.operation);
  const trigger = optionalString(item.trigger);
  return {
    kind: item.kind as MemoryContractKind,
    ...(key !== undefined ? { key } : {}),
    ...(expectedKeys !== undefined ? { expectedKeys } : {}),
    ...(operation !== undefined ? { operation } : {}),
    ...(trigger !== undefined ? { trigger } : {}),
    ...(typeof item.deterministic === 'boolean' ? { deterministic: item.deterministic } : {}),
  };
}

/** Read one scenario from the shared catalog; prompts are never rewritten here. */
export function readMemoryScenario(value: unknown, scenarioId: string): MemoryScenario {
  const catalog = record(value);
  if (!catalog || !Array.isArray(catalog.scenarios)) {
    throw new Error('Invalid Memory scenario catalog');
  }
  const candidate = catalog.scenarios.map(record).find((item) => item?.id === scenarioId);
  if (!candidate) throw new Error(`Unknown memory scenario: ${scenarioId}`);
  const setup = record(candidate.setup);
  if (
    typeof candidate.scope !== 'string' ||
    !Array.isArray(candidate.promptVariants) ||
    !candidate.promptVariants.every((prompt) => typeof prompt === 'string') ||
    !setup ||
    typeof setup.globalMemory !== 'string' ||
    typeof setup.projectMemory !== 'string' ||
    !Number.isSafeInteger(setup.taskCount) ||
    Number(setup.taskCount) < 1
  ) {
    throw new Error(`Invalid Memory scenario fixture: ${scenarioId}`);
  }
  if (
    typeof candidate.expectedDecision !== 'string' ||
    !decisions.has(candidate.expectedDecision)
  ) {
    throw new Error('Invalid Memory scenario expectedDecision');
  }
  if (
    candidate.expectedAction !== 'none' &&
    (typeof candidate.expectedAction !== 'string' || !actions.has(candidate.expectedAction))
  ) {
    throw new Error('Invalid Memory scenario expectedAction');
  }
  for (const key of ['evaluationStatus', 'evaluationReason', 'operation']) {
    if (candidate[key] !== undefined && typeof candidate[key] !== 'string') {
      throw new Error(`Invalid Memory scenario ${key}: ${scenarioId}`);
    }
  }
  const evaluationStatus = optionalString(candidate.evaluationStatus);
  const evaluationReason = optionalString(candidate.evaluationReason);
  const operation = optionalString(candidate.operation);
  const stateContract = readContract(candidate.stateContract);
  return {
    id: scenarioId,
    scope: candidate.scope,
    expectedDecision: candidate.expectedDecision as ExpectedMemoryDecision,
    expectedAction: candidate.expectedAction as MemoryAction | 'none',
    ...(evaluationStatus !== undefined ? { evaluationStatus } : {}),
    ...(evaluationReason !== undefined ? { evaluationReason } : {}),
    promptVariants: candidate.promptVariants as string[],
    setup: {
      globalMemory: setup.globalMemory,
      projectMemory: setup.projectMemory,
      taskCount: Number(setup.taskCount),
    },
    ...(operation !== undefined ? { operation } : {}),
    ...(stateContract !== undefined ? { stateContract } : {}),
  };
}

/** Read one scenario from the evaluator repository; candidate packages never ship the catalog. */
export function worktreeMemoryScenario(repositoryRoot: string, scenarioId: string): MemoryScenario {
  return readMemoryScenario(
    JSON.parse(
      readFileSync(
        join(repositoryRoot, 'packages/evaluation/catalog/memory/scenarios.v1.json'),
        'utf8',
      ),
    ),
    scenarioId,
  );
}

export function isMemoryAction(value: unknown): value is MemoryAction {
  return typeof value === 'string' && actions.has(value);
}
