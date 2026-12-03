import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { loadValueContract } from '../contract/value-contract.js';
import { VALUE_ARM_IDS, type ValueCheck } from '../contract/value-contract-types.js';
import type { ValueRunBindings } from '../execution/value-arms.js';
import { type CheckEvidence, checksOutcome, evaluateCheckSync } from '../execution/value-checks.js';
import { readCheckEvidence } from '../execution/value-evidence-bundle.js';
import { planValueTrials } from '../execution/value-plan.js';
import {
  readTrialRecords,
  type ValueCheckResult,
  type ValueTrialRecord,
  validateTrialRecord,
} from '../execution/value-record.js';
import { isProductOutcome } from './value-outcomes.js';
import type { ValueReport } from './value-report.js';
import { negativeTransferSection } from './value-report-summary.js';

function sha256(content: string | Buffer): string {
  return createHash('sha256').update(content).digest('hex');
}

/** Recompute from persisted raw evidence only; missing file/command evidence stays not-measured. */
function recomputeChecks(
  checks: readonly ValueCheck[],
  evidence: CheckEvidence,
): ValueCheckResult[] {
  const persisted: CheckEvidence = {
    ...evidence,
    persistedOnly: true,
    fileContents: evidence.fileContents ?? {},
    commandResults: evidence.commandResults ?? {},
  };
  return checks.map((check) => evaluateCheckSync(check, persisted));
}

function checksMatch(recomputed: ValueCheckResult[], claimed: ValueTrialRecord['checks']): boolean {
  if (recomputed.length !== claimed.length) return false;
  const claimedById = new Map(claimed.map((check) => [check.id, check]));
  for (const check of recomputed) {
    const other = claimedById.get(check.id);
    if (!other || other.kind !== check.kind || other.passed !== check.passed) return false;
  }
  return true;
}

/**
 * Strict release-side evidence loader. The summary report is never trusted on its own: every
 * expected arm×cell raw trial must exist under the runs directory bound to the report, each
 * product trial's transcript/state/command evidence must be present and hash-verifiable, and the
 * deterministic checks, outcome and negative transfer are recomputed from that raw evidence.
 * Missing/extra/duplicate cells, an empty four-arm set, or an unverifiable hash all fail closed.
 */
export function assertValueReportRawEvidence(report: ValueReport, reportPath: string): void {
  const runsDir = dirname(reportPath);
  const contract = loadValueContract();
  const plans = planValueTrials(contract.corpus);
  const bindings: ValueRunBindings = {
    baseline: report.bindings.baseline,
    candidate: report.bindings.candidate,
  };

  const records = readTrialRecords(runsDir);
  const expectedKeys = new Set(plans.map((plan) => plan.trialId));
  const byTrial = new Map<string, ValueTrialRecord>();
  for (const record of records) {
    const key = `${record.armId}/${record.cellId}`;
    if (byTrial.has(key)) throw new Error(`Release value evidence has a duplicate trial: ${key}`);
    if (!expectedKeys.has(key)) {
      throw new Error(
        `Release value evidence has an unexpected trial outside the contract: ${key}`,
      );
    }
    byTrial.set(key, record);
  }
  for (const key of expectedKeys) {
    if (!byTrial.has(key)) throw new Error(`Release value evidence is missing trial: ${key}`);
  }
  const armsPresent = new Set(records.map((record) => record.armId));
  for (const armId of VALUE_ARM_IDS) {
    if (!armsPresent.has(armId)) {
      throw new Error(`Release value evidence has an empty arm: ${armId}`);
    }
  }
  const summaryArms = new Set(report.arms.map((arm) => arm.armId));
  for (const armId of VALUE_ARM_IDS) {
    if (!summaryArms.has(armId)) {
      throw new Error(`Release value report does not cover all four arms: missing ${armId}`);
    }
  }

  for (const plan of plans) {
    const record = byTrial.get(plan.trialId) as ValueTrialRecord;
    const cell = contract.corpus.cells.find((item) => item.id === plan.cellId);
    const label = plan.trialId;
    const errors = validateTrialRecord(record, contract, bindings);
    if (errors.length > 0) {
      throw new Error(`Release value trial failed contract validation: ${errors.join('; ')}`);
    }
    if (!isProductOutcome(record.outcome)) {
      throw new Error(`Release value trial ${label} is not a measured product outcome`);
    }
    const transcriptPath = join(
      runsDir,
      'transcripts',
      `${record.armId}--${record.cellId}--attempt-${record.attempts}.jsonl`,
    );
    if (!existsSync(transcriptPath)) {
      throw new Error(`Release value trial ${label} has no captured transcript evidence`);
    }
    if (sha256(readFileSync(transcriptPath)) !== record.evidence.transcriptSha256) {
      throw new Error(`Release value trial ${label} transcript hash is unverifiable`);
    }
    const bundle = readCheckEvidence(runsDir, record.armId, record.cellId);
    if (!bundle) {
      throw new Error(`Release value trial ${label} has no raw check evidence`);
    }
    if (record.evidence.finalResponseSha256 === null) {
      if (bundle.finalResponse !== '') {
        throw new Error(`Release value trial ${label} final response evidence drifted`);
      }
    } else if (sha256(bundle.finalResponse) !== record.evidence.finalResponseSha256) {
      throw new Error(`Release value trial ${label} final response hash is unverifiable`);
    }
    const evidence: CheckEvidence = {
      finalResponse: bundle.finalResponse,
      toolCommands: bundle.toolCommands,
      state: bundle.state,
      repo: runsDir,
      changed: bundle.changed,
      fileContents: bundle.fileContents,
      commandResults: bundle.commandResults,
    };
    const recomputed = recomputeChecks(cell?.oracle.deterministic?.checks ?? [], evidence);
    const verdict = checksOutcome(recomputed);
    if (verdict !== record.outcome) {
      throw new Error(
        `Release value trial ${label} outcome ${record.outcome} is not reproducible from raw evidence (${verdict})`,
      );
    }
    if (!checksMatch(recomputed, record.checks)) {
      throw new Error(`Release value trial ${label} checks are not reproducible from raw evidence`);
    }
  }

  const negativeTransfer = negativeTransferSection(plans, byTrial);
  if (negativeTransfer.status !== 'none') {
    throw new Error(
      'Release value evidence recomputes a detected or inconclusive negative transfer',
    );
  }
}
