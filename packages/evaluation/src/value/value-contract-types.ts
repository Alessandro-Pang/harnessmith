export const VALUE_ARM_IDS = [
  'no-memory',
  'simple-fulltext',
  'current-harness',
  'final-candidate',
] as const;
export type ValueArmId = (typeof VALUE_ARM_IDS)[number];

export const VALUE_OUTCOMES = [
  'passed',
  'behavior-failed',
  'evaluator-inconclusive',
  'evaluator-failed',
  'infra-inconclusive',
  'infra-blocked',
  'not-measured',
] as const;
export type ValueOutcome = (typeof VALUE_OUTCOMES)[number];

export const VALUE_REASON_CODES = [
  'fixture-missing',
  'oracle-missing',
  'judge-not-calibrated',
  'transport-unavailable',
  'host-auth-missing',
  'budget-exhausted',
  'telemetry-missing',
  'storage-unavailable',
] as const;
export type ValueReasonCode = (typeof VALUE_REASON_CODES)[number];

export const VALUE_COST_FIELDS = [
  'elapsedMs',
  'hostCalls',
  'toolCalls',
  'judgeCalls',
  'inputTokens',
  'outputTokens',
] as const;
export type ValueCostField = (typeof VALUE_COST_FIELDS)[number];
export type ValueCostValue = number | 'not-measured';
export type ValueCost = Record<ValueCostField, ValueCostValue>;

export interface ValueBudget {
  maxTurns: number;
  maxToolCalls: number;
  maxWallClockMs: number;
  maxOutputBytes: number;
}

export interface ValueCheck {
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

export interface ValueFixture {
  id: string;
  kind: string;
  description: string;
  marker?: string;
}

type ValueInput =
  | { kind: 'prompt'; prompt: string }
  | { kind: 'turns'; turns: { session: number; prompt: string }[] }
  | { kind: 'scenario-ref'; path: string; scenarioId: string };

export interface ValueCell {
  id: string;
  capability: string;
  heldOut: boolean;
  arms: ValueArmId[];
  expectedByArm: Partial<Record<ValueArmId, 'expected-pass' | 'expected-fail'>>;
  input: ValueInput;
  fixtures: ValueFixture[];
  oracle: ValueOracle;
  budget: ValueBudget;
  notes?: string;
}

export interface ValueArm {
  id: ValueArmId;
  description: string;
  memoryAccess: 'none' | 'fulltext-only' | 'harness';
  harnessGuidance: boolean;
  candidateBinding: 'fixture-config' | 'baseline-artifact' | 'candidate-artifact';
}

export interface ValueCorpus {
  schemaVersion: number;
  corpusId: string;
  contractKind: string;
  description: string;
  designSource: { path: string; sections: string[] };
  separation: { correctnessCatalogs: string[]; sharedCellIdsForbidden: boolean; policy: string };
  arms: ValueArm[];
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

/** Capabilities an arm structurally provides; absent capabilities are reported, never faked. */
export interface ArmCapabilities {
  memoryRead: boolean;
  memoryWrite: boolean;
  profile: boolean;
  task: boolean;
  handoff: boolean;
  guidance: boolean;
}
