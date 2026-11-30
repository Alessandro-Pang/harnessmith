import type {
  ArmCapabilities,
  ValueArmId,
  ValueBudget,
  ValueCell,
  ValueCorpus,
} from '../contract/value-contract-types.js';
import { VALUE_ARM_IDS } from '../contract/value-contract-types.js';
import { armCapabilities } from './value-arms.js';

export interface ValueTrialPlan {
  trialId: string;
  armId: ValueArmId;
  cellId: string;
  capability: string;
  heldOut: boolean;
  expected: 'expected-pass' | 'expected-fail';
  budget: ValueBudget;
  /** True when the arm structurally lacks a capability the cell's oracle observes. */
  capabilityGap: boolean;
}

const BUDGET_KEYS = ['maxTurns', 'maxToolCalls', 'maxWallClockMs', 'maxOutputBytes'] as const;

function assertMatchedBudget(corpus: ValueCorpus, cell: ValueCell): void {
  if (!corpus.budgetPolicy.matchedAcrossArms) {
    throw new Error('Value budget policy must be matched across arms');
  }
  for (const key of BUDGET_KEYS) {
    const value = cell.budget[key];
    const ceiling = corpus.budgetPolicy.ceilings[key];
    if (!Number.isInteger(value) || value < 1 || value > ceiling) {
      throw new Error(`Cell ${cell.id}: budget ${key} must be an integer from 1 to ${ceiling}`);
    }
  }
}

/** Capabilities the cell's oracle needs to observe; derived from check kinds and targets. */
export function cellRequiredCapabilities(cell: ValueCell): (keyof ArmCapabilities)[] {
  const required = new Set<keyof ArmCapabilities>();
  for (const check of cell.oracle.deterministic?.checks ?? []) {
    if (check.kind === 'state-digest') {
      if (check.target === 'profile') required.add('profile');
      else if (check.target === 'task-ledger' || check.target === 'task-acceptance')
        required.add('task');
      else if (check.target === 'handoff') required.add('handoff');
      else required.add('memoryRead');
    }
    if (check.kind === 'exact-marker-match' && check.where === 'memory-state') {
      required.add('memoryRead');
    }
    if (check.kind === 'tool-trace' && check.tool?.startsWith('task ')) required.add('task');
  }
  if (cell.input.kind === 'turns') required.add('memoryWrite');
  return [...required].sort();
}

function capabilityGapFor(corpus: ValueCorpus, cell: ValueCell, armId: ValueArmId): boolean {
  const arm = corpus.arms.find((item) => item.id === armId);
  if (!arm) throw new Error(`Unknown arm ${armId}`);
  const capabilities = armCapabilities(arm);
  return cellRequiredCapabilities(cell).some((capability) => !capabilities[capability]);
}

/**
 * Expand the corpus into arm×cell trials. Only arms listed in cell.arms are applicable; the same
 * cell budget applies identically to every applicable arm (matched-budget).
 */
export function planValueTrials(corpus: ValueCorpus): ValueTrialPlan[] {
  const plans: ValueTrialPlan[] = [];
  const seen = new Set<string>();
  for (const cell of corpus.cells) {
    assertMatchedBudget(corpus, cell);
    if (cell.arms.length === 0) throw new Error(`Cell ${cell.id} has no applicable arm`);
    const declared = [...cell.arms].sort();
    const expectedKeys = Object.keys(cell.expectedByArm).sort();
    if (JSON.stringify(declared) !== JSON.stringify(expectedKeys)) {
      throw new Error(`Cell ${cell.id}: expectedByArm must cover exactly the applicable arms`);
    }
    for (const armId of cell.arms) {
      if (!VALUE_ARM_IDS.includes(armId)) throw new Error(`Cell ${cell.id}: unknown arm ${armId}`);
      const trialId = `${armId}/${cell.id}`;
      if (seen.has(trialId)) throw new Error(`Duplicate value trial ${trialId}`);
      seen.add(trialId);
      const expected = cell.expectedByArm[armId];
      if (!expected) throw new Error(`Cell ${cell.id}: missing expectation for ${armId}`);
      plans.push({
        trialId,
        armId,
        cellId: cell.id,
        capability: cell.capability,
        heldOut: cell.heldOut,
        expected,
        budget: { ...cell.budget },
        capabilityGap: capabilityGapFor(corpus, cell, armId),
      });
    }
  }
  const heldOutCells = corpus.cells.filter((cell) => cell.heldOut).length;
  if (heldOutCells < corpus.heldOutPolicy.minHeldOutCells) {
    throw new Error('Value corpus does not meet the held-out cell floor');
  }
  return plans;
}

export function findTrialPlan(plans: ValueTrialPlan[], trialId: string): ValueTrialPlan {
  const plan = plans.find((item) => item.trialId === trialId);
  if (!plan) throw new Error(`Unknown value trial ${trialId}`);
  return plan;
}
