import type { ValueContract } from '../contract/value-contract.js';
import type { ValueArmId, ValueOutcome } from '../contract/value-contract-types.js';
import type { ValueRunBindings } from '../execution/value-arms.js';
import type { ValueTrialPlan } from '../execution/value-plan.js';
import { type ValueTrialRecord, validateTrialRecord } from '../execution/value-record.js';
import { isProductOutcome } from './value-outcomes.js';
import {
  type ArmReport,
  buildArmReports,
  collectInconclusive,
  type NegativeTransferCell,
  negativeTransferSection,
  recordDigestDrift,
} from './value-report-summary.js';

export interface ValueReport {
  schemaVersion: 1;
  recordType: 'value-comparison-report';
  generatedAt: string;
  /** Git HEAD the four-arm evidence was produced at; null when not captured. */
  head: string | null;
  contract: {
    corpusId: string;
    corpusDigest: string;
    evaluatorContractSha256: string;
    freezeStatus: string;
    frozenAt: string | null;
  };
  bindings: {
    baseline: { path: string; sha256: string };
    candidate: { path: string; sha256: string };
    hostId: string;
    hostVersion: string;
    modelId: string;
  };
  contractConsistency: 'consistent' | 'mixed-digests-forbidden';
  validationErrors: string[];
  rerunAllArms: boolean;
  result: 'measured' | 'inconclusive' | 'stale-contract';
  arms: ArmReport[];
  negativeTransfer: {
    baselineArm: 'current-harness';
    candidateArm: 'final-candidate';
    status: 'detected' | 'none' | 'inconclusive';
    cells: NegativeTransferCell[];
    successRateRegression: { baseline: number; candidate: number; delta: number } | null;
  };
  inconclusive: {
    armId: ValueArmId;
    cellId: string;
    outcome: ValueOutcome;
    reasonCode: string | null;
  }[];
  notes: string[];
}

export interface BuildValueReportInput {
  contract: ValueContract;
  bindings: ValueRunBindings;
  plans: ValueTrialPlan[];
  records: ValueTrialRecord[];
  hostId: string;
  hostVersion: string;
  modelId: string;
  generatedAt: string;
  head?: string | null;
}

function reportNotes(contract: ValueContract, mixedDigests: boolean): string[] {
  const notes = [
    'Held-out cells are reported separately and were never used for tuning (heldOutPolicy).',
    'Uncalibrated judges stay advisory; product outcomes come from deterministic checks only.',
    'Success rates use only passed/behavior-failed; infra and evaluator failures never count as product passes.',
  ];
  if (contract.corpus.freeze.status !== 'frozen') {
    notes.push(
      'Value contract is proposed, not frozen; results are provisional and cannot serve as release evidence (T00-02).',
    );
  }
  if (mixedDigests) {
    notes.push(
      'Contract digests changed: all four arms must be re-run under the new contract; old-digest records are never mixed (T08-04).',
    );
  }
  return notes;
}

/**
 * Build the four-arm comparison report. Records whose digests drift from the current contract are
 * never aggregated with current ones: the report demands a full four-arm re-run (T08-04).
 */
export function buildValueReport(input: BuildValueReportInput): ValueReport {
  const { contract, bindings, plans, records } = input;
  const validationErrors: string[] = [];
  const byTrial = new Map<string, ValueTrialRecord>();
  let mixedDigests = false;
  for (const record of records) {
    const key = `${record.armId}/${record.cellId}`;
    if (byTrial.has(key)) validationErrors.push(`${key}: duplicate trial record`);
    byTrial.set(key, record);
    validationErrors.push(...validateTrialRecord(record, contract, bindings));
    for (const [field, actual, expected] of [
      ['hostId', record.hostId, input.hostId],
      ['hostVersion', record.hostVersion, input.hostVersion],
      ['modelId', record.modelId, input.modelId],
    ] as const) {
      if (actual !== expected) {
        validationErrors.push(`${key}: ${field} mismatch: record=${actual}, report=${expected}`);
      }
    }
    if (recordDigestDrift(record, contract)) mixedDigests = true;
  }
  const anyNonProduct = records.some((record) => !isProductOutcome(record.outcome));
  const anyMissing = plans.some((plan) => !byTrial.has(plan.trialId));
  // A proposed (unfrozen) contract can never serve as measured release evidence; its results
  // stay provisional/inconclusive until WP0 freezes the corpus and evaluator digests (T00-02).
  const proposed = contract.corpus.freeze.status !== 'frozen';
  const result = mixedDigests
    ? 'stale-contract'
    : proposed || anyNonProduct || anyMissing || validationErrors.length > 0
      ? 'inconclusive'
      : 'measured';
  return {
    schemaVersion: 1,
    recordType: 'value-comparison-report',
    generatedAt: input.generatedAt,
    head: input.head ?? null,
    contract: {
      corpusId: contract.corpus.corpusId,
      corpusDigest: contract.corpusDigest,
      evaluatorContractSha256: contract.evaluatorContractSha256,
      freezeStatus: contract.corpus.freeze.status,
      frozenAt: contract.corpus.freeze.frozenAt,
    },
    bindings: {
      baseline: bindings.baseline,
      candidate: bindings.candidate,
      hostId: input.hostId,
      hostVersion: input.hostVersion,
      modelId: input.modelId,
    },
    contractConsistency: mixedDigests ? 'mixed-digests-forbidden' : 'consistent',
    validationErrors,
    rerunAllArms: mixedDigests,
    result,
    arms: mixedDigests ? [] : buildArmReports(contract, bindings, plans, byTrial),
    negativeTransfer: mixedDigests
      ? {
          baselineArm: 'current-harness',
          candidateArm: 'final-candidate',
          status: 'inconclusive',
          cells: [],
          successRateRegression: null,
        }
      : negativeTransferSection(plans, byTrial),
    inconclusive: mixedDigests ? [] : collectInconclusive(plans, byTrial),
    notes: reportNotes(contract, mixedDigests),
  };
}
