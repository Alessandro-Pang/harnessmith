import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ValueContract } from '../contract/value-contract.js';
import type {
  ValueArmId,
  ValueCost,
  ValueOutcome,
  ValueReasonCode,
} from '../contract/value-contract-types.js';
import { assertCostComplete } from '../reporting/value-cost.js';
import type { ValueTermination } from '../reporting/value-outcomes.js';
import {
  assertOutcomeReason,
  isProductOutcome,
  isValueOutcome,
} from '../reporting/value-outcomes.js';
import { assertRecordArmBinding, type ValueRunBindings } from './value-arms.js';
import { validateProductEvidence } from './value-checks.js';
import type { ValueTrialPlan } from './value-plan.js';

export interface ValueCheckResult {
  id: string;
  kind: string;
  passed: boolean | 'not-measured';
  detail?: string;
}

export interface ValueTrialRecord {
  schemaVersion: 1;
  recordType: 'value-trial';
  armId: ValueArmId;
  cellId: string;
  candidateBinding: string;
  candidateArtifactSha256: string;
  installedPackageSha256: string | null;
  hostId: string;
  hostVersion: string;
  modelId: string;
  modelVersion: string;
  corpusDigest: string;
  cellContractSha256: string;
  evaluatorContractSha256: string;
  evaluatedAt: string;
  startedAt: string;
  finishedAt: string;
  heldOut: boolean;
  capability: string;
  expected: 'expected-pass' | 'expected-fail';
  capabilityGap: boolean;
  outcome: ValueOutcome;
  reasonCode: ValueReasonCode | null;
  termination: ValueTermination;
  attempts: number;
  transportFailures: number;
  cost: ValueCost;
  checks: ValueCheckResult[];
  judge: { role: 'advisory'; status: 'not-run' | 'not-calibrated'; criteria: string[] } | null;
  evidence: { finalResponseSha256: string | null; transcriptSha256: string | null };
  notes?: string;
}

const SHA256_PATTERN = /^[a-f0-9]{64}$/u;
const TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/u;

export function buildTrialRecordBase(input: {
  plan: ValueTrialPlan;
  contract: ValueContract;
  bindings: ValueRunBindings;
  armBinding: { candidateBinding: string; boundSha256: string; artifactPath: string | null };
  hostId: string;
  hostVersion: string;
  modelId: string;
  modelVersion: string;
}): Omit<
  ValueTrialRecord,
  | 'outcome'
  | 'reasonCode'
  | 'termination'
  | 'attempts'
  | 'transportFailures'
  | 'cost'
  | 'checks'
  | 'judge'
  | 'evidence'
  | 'evaluatedAt'
  | 'startedAt'
  | 'finishedAt'
> {
  const { plan, contract, armBinding } = input;
  return {
    schemaVersion: 1,
    recordType: 'value-trial',
    armId: plan.armId,
    cellId: plan.cellId,
    candidateBinding: armBinding.candidateBinding,
    candidateArtifactSha256: armBinding.boundSha256,
    installedPackageSha256: armBinding.artifactPath === null ? null : armBinding.boundSha256,
    hostId: input.hostId,
    hostVersion: input.hostVersion,
    modelId: input.modelId,
    modelVersion: input.modelVersion,
    corpusDigest: contract.corpusDigest,
    cellContractSha256: contract.cellDigests.get(plan.cellId) ?? '',
    evaluatorContractSha256: contract.evaluatorContractSha256,
    heldOut: plan.heldOut,
    capability: plan.capability,
    expected: plan.expected,
    capabilityGap: plan.capabilityGap,
  };
}

/** Validate one trial record against the current contract and arm bindings; returns all errors. */
export function validateTrialRecord(
  record: ValueTrialRecord,
  contract: ValueContract,
  bindings: ValueRunBindings,
): string[] {
  const errors: string[] = [];
  const label = `${record.armId}/${record.cellId}`;
  if (record.schemaVersion !== 1 || record.recordType !== 'value-trial') {
    errors.push(`${label}: unsupported value trial record version/type`);
  }
  const cell = contract.corpus.cells.find((item) => item.id === record.cellId);
  if (!cell) errors.push(`${label}: cell is not part of the current value corpus`);
  else {
    if (!cell.arms.includes(record.armId))
      errors.push(`${label}: arm is not applicable to the cell`);
    if (record.heldOut !== cell.heldOut)
      errors.push(`${label}: heldOut flag drifted from the cell`);
    if (record.expected !== cell.expectedByArm[record.armId]) {
      errors.push(`${label}: expectation drifted from the cell contract`);
    }
  }
  if (record.corpusDigest !== contract.corpusDigest)
    errors.push(`${label}: corpus digest mismatch`);
  if (record.evaluatorContractSha256 !== contract.evaluatorContractSha256) {
    errors.push(`${label}: evaluator contract digest mismatch`);
  }
  if (cell && record.cellContractSha256 !== contract.cellDigests.get(cell.id)) {
    errors.push(`${label}: cell contract digest mismatch`);
  }
  for (const field of [
    record.corpusDigest,
    record.cellContractSha256,
    record.evaluatorContractSha256,
    record.candidateArtifactSha256,
  ]) {
    if (!SHA256_PATTERN.test(field)) errors.push(`${label}: invalid sha256 field value`);
  }
  for (const field of [record.evaluatedAt, record.startedAt, record.finishedAt]) {
    if (!TIMESTAMP_PATTERN.test(field)) errors.push(`${label}: invalid timestamp field value`);
  }
  if (!isValueOutcome(record.outcome)) errors.push(`${label}: unknown outcome`);
  else {
    try {
      assertOutcomeReason(record.outcome, record.reasonCode);
    } catch (error) {
      errors.push(`${label}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (isProductOutcome(record.outcome)) {
    errors.push(...validateProductEvidence(record, cell, label));
  }
  try {
    assertCostComplete(record.cost);
  } catch (error) {
    errors.push(`${label}: ${error instanceof Error ? error.message : String(error)}`);
  }
  try {
    assertRecordArmBinding(record, bindings);
  } catch (error) {
    errors.push(`${label}: ${error instanceof Error ? error.message : String(error)}`);
  }
  return errors;
}

export function trialRecordPath(outputDir: string, armId: string, cellId: string): string {
  return join(outputDir, 'trials', armId, `${cellId}.json`);
}

export function writeTrialRecord(outputDir: string, record: ValueTrialRecord): string {
  const path = trialRecordPath(outputDir, record.armId, record.cellId);
  mkdirSync(join(outputDir, 'trials', record.armId), { recursive: true });
  writeFileSync(path, `${JSON.stringify(record, null, 2)}\n`, { flag: 'wx' });
  return path;
}

export function readTrialRecords(runsDir: string): ValueTrialRecord[] {
  const trialsRoot = join(runsDir, 'trials');
  if (!existsSync(trialsRoot)) return [];
  const records: ValueTrialRecord[] = [];
  for (const armEntry of readdirSync(trialsRoot, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    if (!armEntry.isDirectory()) continue;
    for (const file of readdirSync(join(trialsRoot, armEntry.name)).sort()) {
      if (!file.endsWith('.json')) continue;
      records.push(
        JSON.parse(readFileSync(join(trialsRoot, armEntry.name, file), 'utf8')) as ValueTrialRecord,
      );
    }
  }
  return records;
}
