import type { ValueContract } from '../contract/value-contract.js';
import type { ValueArmId, ValueCost, ValueOutcome } from '../contract/value-contract-types.js';
import { VALUE_OUTCOMES } from '../contract/value-contract-types.js';
import {
  armCapabilities,
  type ValueRunBindings,
  valueArmBinding,
} from '../execution/value-arms.js';
import type { ValueTrialPlan } from '../execution/value-plan.js';
import type { ValueTrialRecord } from '../execution/value-record.js';
import { aggregateCosts, type CostAggregate } from './value-cost.js';
import {
  isProductOutcome,
  type ProductSuccessSummary,
  productSuccessSummary,
} from './value-outcomes.js';

interface ArmSectionSummary {
  counts: Record<ValueOutcome, number>;
  product: ProductSuccessSummary;
  cost: CostAggregate;
}

export interface ArmReport {
  armId: ValueArmId;
  memoryAccess: string;
  harnessGuidance: boolean;
  candidateBinding: string;
  packageSource: string;
  capabilities: ReturnType<typeof armCapabilities>;
  original: ArmSectionSummary;
  heldOut: ArmSectionSummary;
  missingTrials: string[];
  capabilityGapTrials: string[];
}

export interface NegativeTransferCell {
  cellId: string;
  baselineOutcome: ValueOutcome | 'missing';
  candidateOutcome: ValueOutcome | 'missing';
  classification: 'negative-transfer' | 'no-transfer' | 'inconclusive';
}

function emptyCounts(): Record<ValueOutcome, number> {
  return Object.fromEntries(VALUE_OUTCOMES.map((outcome) => [outcome, 0])) as Record<
    ValueOutcome,
    number
  >;
}

/** Summarize one arm section; missing trials count as not-measured, never as passes. */
function summarizeSection(
  plans: ValueTrialPlan[],
  byTrial: Map<string, ValueTrialRecord>,
): ArmSectionSummary {
  const counts = emptyCounts();
  const costs: ValueCost[] = [];
  for (const plan of plans) {
    const record = byTrial.get(plan.trialId);
    counts[record ? record.outcome : 'not-measured'] += 1;
    if (record) costs.push(record.cost);
  }
  const outcomes = plans.map((plan) => byTrial.get(plan.trialId)?.outcome ?? 'not-measured');
  return { counts, product: productSuccessSummary(outcomes), cost: aggregateCosts(costs) };
}

export function recordDigestDrift(record: ValueTrialRecord, contract: ValueContract): boolean {
  const cellDigest = contract.cellDigests.get(record.cellId);
  return (
    record.corpusDigest !== contract.corpusDigest ||
    record.evaluatorContractSha256 !== contract.evaluatorContractSha256 ||
    (cellDigest !== undefined && record.cellContractSha256 !== cellDigest)
  );
}

export function buildArmReports(
  contract: ValueContract,
  bindings: ValueRunBindings,
  plans: ValueTrialPlan[],
  byTrial: Map<string, ValueTrialRecord>,
): ArmReport[] {
  return contract.corpus.arms.map((arm) => {
    const armPlans = plans.filter((plan) => plan.armId === arm.id);
    const binding = valueArmBinding(arm.id, bindings);
    return {
      armId: arm.id,
      memoryAccess: arm.memoryAccess,
      harnessGuidance: arm.harnessGuidance,
      candidateBinding: binding.candidateBinding,
      packageSource: binding.packageSource,
      capabilities: armCapabilities(arm),
      original: summarizeSection(
        armPlans.filter((plan) => !plan.heldOut),
        byTrial,
      ),
      heldOut: summarizeSection(
        armPlans.filter((plan) => plan.heldOut),
        byTrial,
      ),
      missingTrials: armPlans
        .filter((plan) => !byTrial.has(plan.trialId))
        .map((plan) => plan.cellId),
      capabilityGapTrials: armPlans.filter((plan) => plan.capabilityGap).map((plan) => plan.cellId),
    };
  });
}

export function collectInconclusive(
  plans: ValueTrialPlan[],
  byTrial: Map<string, ValueTrialRecord>,
): { armId: ValueArmId; cellId: string; outcome: ValueOutcome; reasonCode: string | null }[] {
  const entries: {
    armId: ValueArmId;
    cellId: string;
    outcome: ValueOutcome;
    reasonCode: string | null;
  }[] = [];
  for (const plan of plans) {
    const record = byTrial.get(plan.trialId);
    const outcome = record?.outcome ?? 'not-measured';
    if (!isProductOutcome(outcome)) {
      entries.push({
        armId: plan.armId,
        cellId: plan.cellId,
        outcome,
        reasonCode: record?.reasonCode ?? 'transport-unavailable',
      });
    }
  }
  return entries;
}

/** Negative transfer is only measured between the two full-capability Harness arms. */
export function negativeTransferSection(
  plans: ValueTrialPlan[],
  byTrial: Map<string, ValueTrialRecord>,
): {
  baselineArm: 'current-harness';
  candidateArm: 'final-candidate';
  status: 'detected' | 'none' | 'inconclusive';
  cells: NegativeTransferCell[];
  successRateRegression: { baseline: number; candidate: number; delta: number } | null;
} {
  const cells: NegativeTransferCell[] = [];
  const sharedCellIds = new Set(
    plans.filter((plan) => plan.armId === 'current-harness').map((plan) => plan.cellId),
  );
  for (const cellId of [...sharedCellIds].sort()) {
    if (!plans.some((plan) => plan.armId === 'final-candidate' && plan.cellId === cellId)) continue;
    const baseline = byTrial.get(`current-harness/${cellId}`)?.outcome ?? 'missing';
    const candidate = byTrial.get(`final-candidate/${cellId}`)?.outcome ?? 'missing';
    const bothProduct =
      baseline !== 'missing' &&
      candidate !== 'missing' &&
      isProductOutcome(baseline) &&
      isProductOutcome(candidate);
    const classification = !bothProduct
      ? 'inconclusive'
      : baseline === 'passed' && candidate === 'behavior-failed'
        ? 'negative-transfer'
        : 'no-transfer';
    cells.push({ cellId, baselineOutcome: baseline, candidateOutcome: candidate, classification });
  }
  const baselineProduct = productSuccessSummary(
    cells
      .filter((cell) => cell.baselineOutcome !== 'missing')
      .map((cell) => cell.baselineOutcome as ValueOutcome),
  );
  const candidateProduct = productSuccessSummary(
    cells
      .filter((cell) => cell.candidateOutcome !== 'missing')
      .map((cell) => cell.candidateOutcome as ValueOutcome),
  );
  const successRateRegression =
    baselineProduct.successRate !== null && candidateProduct.successRate !== null
      ? {
          baseline: baselineProduct.successRate,
          candidate: candidateProduct.successRate,
          delta: candidateProduct.successRate - baselineProduct.successRate,
        }
      : null;
  const status = cells.some((cell) => cell.classification === 'negative-transfer')
    ? 'detected'
    : cells.some((cell) => cell.classification === 'inconclusive')
      ? 'inconclusive'
      : 'none';
  return {
    baselineArm: 'current-harness',
    candidateArm: 'final-candidate',
    status,
    cells,
    successRateRegression,
  };
}
