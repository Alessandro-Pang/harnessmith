import type {
  ValueCost,
  ValueCostField,
  ValueCostValue,
} from '../contract/value-contract-types.js';
import { VALUE_COST_FIELDS } from '../contract/value-contract-types.js';

export function emptyCost(): ValueCost {
  return {
    elapsedMs: 'not-measured',
    hostCalls: 'not-measured',
    toolCalls: 'not-measured',
    judgeCalls: 'not-measured',
    inputTokens: 'not-measured',
    outputTokens: 'not-measured',
  };
}

function costValue(field: ValueCostField, value: unknown): ValueCostValue {
  if (value === 'not-measured' || value === undefined || value === null) return 'not-measured';
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(`Cost field ${field} must be a non-negative integer or not-measured`);
  }
  return value;
}

/**
 * Record only measured telemetry. Missing fields stay not-measured; estimating tokens or cost
 * from character counts is forbidden by the corpus costContract.
 */
export function recordCost(input: Partial<Record<ValueCostField, unknown>>): ValueCost {
  const cost = emptyCost();
  for (const field of VALUE_COST_FIELDS) cost[field] = costValue(field, input[field]);
  return cost;
}

export function assertCostComplete(cost: ValueCost): void {
  for (const field of VALUE_COST_FIELDS) {
    const value = cost[field];
    if (value !== 'not-measured' && (!Number.isSafeInteger(value) || value < 0)) {
      throw new Error(`Cost field ${field} must be a non-negative integer or not-measured`);
    }
  }
}

export interface CostAggregate {
  cost: ValueCost;
  measuredTrials: number;
  totalTrials: number;
}

/**
 * Aggregate across trials. A field is only summed when every trial measured it; one missing
 * measurement makes the aggregate not-measured instead of a partial total presented as complete.
 */
export function aggregateCosts(costs: readonly ValueCost[]): CostAggregate {
  const cost = emptyCost();
  for (const field of VALUE_COST_FIELDS) {
    const values = costs.map((item) => item[field]);
    if (values.length > 0 && values.every((value) => typeof value === 'number')) {
      cost[field] = values.reduce<number>((sum, value) => sum + (value as number), 0);
    }
  }
  const measuredTrials = costs.filter((item) =>
    VALUE_COST_FIELDS.every((field) => typeof item[field] === 'number'),
  ).length;
  return { cost, measuredTrials, totalTrials: costs.length };
}
