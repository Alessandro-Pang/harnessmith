import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  loadValueContract,
  sha256Hex,
  type ValueContract,
} from '../../../packages/evaluation/src/value/contract/value-contract.js';
import type { ValueCell } from '../../../packages/evaluation/src/value/contract/value-contract-types.js';
import {
  type ValueRunBindings,
  valueArmBinding,
} from '../../../packages/evaluation/src/value/execution/value-arms.js';
import { writeCheckEvidence } from '../../../packages/evaluation/src/value/execution/value-evidence-bundle.js';
import {
  planValueTrials,
  type ValueTrialPlan,
} from '../../../packages/evaluation/src/value/execution/value-plan.js';
import {
  buildTrialRecordBase,
  type ValueTrialRecord,
  writeTrialRecord,
} from '../../../packages/evaluation/src/value/execution/value-record.js';
import { recordCost } from '../../../packages/evaluation/src/value/reporting/value-cost.js';
import {
  buildArmReports,
  collectInconclusive,
  negativeTransferSection,
} from '../../../packages/evaluation/src/value/reporting/value-report-summary.js';
import { valueReportFileSha256, writeReleaseValueEvidence } from '../release-value-evidence.js';

/**
 * Vitest-free core of the frozen four-arm value fixture, shared by the vitest suite and the
 * native c8 evidence driver. The loader only compares binding digests structurally, so the
 * candidate path may be any stable label; no artifact file is read at gate time.
 */
function fixtureBindings(candidateSha256: string, candidatePath: string): ValueRunBindings {
  return {
    baseline: { path: '/baseline.tgz', sha256: 'b'.repeat(64) },
    candidate: { path: candidatePath, sha256: candidateSha256 },
  };
}

/** Craft raw evidence that satisfies every deterministic check of one cell (all checks pass). */
function buildCellEvidence(cell: ValueCell) {
  const checks = cell.oracle.deterministic?.checks ?? [];
  const finalMarkers = checks
    .filter(
      (c) =>
        c.kind === 'exact-marker-match' &&
        c.where === 'final-response' &&
        c.expectation === 'present',
    )
    .map((c) => c.marker ?? '');
  const memoryMarkers = checks
    .filter(
      (c) =>
        c.kind === 'exact-marker-match' &&
        c.where === 'memory-state' &&
        c.expectation === 'present',
    )
    .map((c) => c.marker ?? '');
  const empty = { digest: 'empty', text: '', files: 0 };
  const state: Record<string, { before: typeof empty; after: typeof empty }> = {
    'project-memory': { before: { ...empty }, after: { ...empty, text: memoryMarkers.join(' ') } },
    'global-memory': { before: { ...empty }, after: { ...empty } },
  };
  for (const check of checks) {
    if (check.kind !== 'state-digest') continue;
    const target = check.target ?? '';
    state[target] ??= { before: { ...empty }, after: { ...empty } };
    const entry = state[target];
    if (check.expectation === 'unchanged') {
      entry.before = { ...entry.before, digest: `same-${target}` };
      entry.after = { ...entry.after, digest: `same-${target}` };
    } else if (check.expectation === 'changed') {
      entry.before = { ...entry.before, digest: `before-${target}` };
      entry.after = { ...entry.after, digest: `after-${target}`, files: 1 };
    } else if (check.expectation === 'present') {
      entry.after = { ...entry.after, digest: `after-${target}`, files: 1 };
    } else {
      entry.after = { ...entry.after, digest: 'empty', files: 0 };
    }
  }
  const fileContents: Record<string, string> = {};
  for (const check of checks) {
    if (check.kind === 'exact-marker-match' && check.where === 'file-content' && check.path) {
      fileContents[check.path] = `${check.marker ?? ''} file content`;
    }
  }
  const commandResults: Record<string, number> = {};
  for (const check of checks) {
    if (check.kind === 'command-exit' && check.command) {
      commandResults[check.command] = check.expectedExitCode ?? 0;
    }
  }
  return {
    finalResponse: finalMarkers.join(' '),
    toolCommands: [] as string[],
    state,
    changed: [] as string[],
    fileContents,
    commandResults,
  };
}

function buildTrial(input: {
  contract: ValueContract;
  bindings: ValueRunBindings;
  plan: ValueTrialPlan;
  cell: ValueCell;
}): {
  record: ValueTrialRecord;
  transcript: string;
  evidence: ReturnType<typeof buildCellEvidence>;
} {
  const { contract, bindings, plan, cell } = input;
  const evidence = buildCellEvidence(cell);
  const transcript = `${plan.trialId} transcript\n`;
  const timestamp = '2026-08-24T12:00:00.000Z';
  const checks = (cell.oracle.deterministic?.checks ?? []).map((check) => ({
    id: check.id,
    kind: check.kind,
    passed: true,
  }));
  const record: ValueTrialRecord = {
    ...buildTrialRecordBase({
      plan,
      contract,
      bindings,
      armBinding: valueArmBinding(plan.armId, bindings),
      hostId: 'codex',
      hostVersion: 'codex-test 1.0.0',
      modelId: 'test-model',
      modelVersion: 'not-measured',
    }),
    evaluatedAt: timestamp,
    startedAt: timestamp,
    finishedAt: timestamp,
    outcome: 'passed',
    reasonCode: null,
    termination: 'completed',
    attempts: 1,
    transportFailures: 0,
    cost: recordCost({
      elapsedMs: 100,
      hostCalls: 1,
      toolCalls: 0,
      judgeCalls: 0,
      inputTokens: 10,
      outputTokens: 5,
    }),
    checks,
    judge: null,
    evidence: {
      finalResponseSha256: evidence.finalResponse ? sha256Hex(evidence.finalResponse) : null,
      transcriptSha256: sha256Hex(transcript),
    },
  };
  return { record, transcript, evidence };
}

/**
 * Build a complete frozen measured four-arm runs directory (raw trials + transcripts + check
 * evidence) and its summary report, bound to one exact candidate digest and HEAD. The summary is
 * derived from the same raw records the strict release loader recomputes, so a faithful fixture
 * passes while any tampering with the raw evidence is rejected.
 */
export function writeValueReportCore(
  directory: string,
  overrides: Record<string, unknown>,
  candidateSha256: string,
  head: string,
  candidatePath: string,
): string {
  const contract = loadValueContract();
  const bindings = fixtureBindings(candidateSha256, candidatePath);
  const plans = planValueTrials(contract.corpus);
  const byTrial = new Map<string, ValueTrialRecord>();
  mkdirSync(join(directory, 'transcripts'), { recursive: true });
  for (const plan of plans) {
    const cell = contract.corpus.cells.find((item) => item.id === plan.cellId) as ValueCell;
    const { record, transcript, evidence } = buildTrial({ contract, bindings, plan, cell });
    writeTrialRecord(directory, record);
    writeFileSync(
      join(directory, 'transcripts', `${plan.armId}--${plan.cellId}--attempt-1.jsonl`),
      transcript,
    );
    writeCheckEvidence(directory, plan.armId, plan.cellId, evidence);
    byTrial.set(plan.trialId, record);
  }
  const report = {
    schemaVersion: 1,
    recordType: 'value-comparison-report',
    generatedAt: '2026-08-24T12:00:00.000Z',
    head,
    contract: {
      corpusId: contract.corpus.corpusId,
      corpusDigest: contract.corpusDigest,
      evaluatorContractSha256: contract.evaluatorContractSha256,
      freezeStatus: 'frozen',
      frozenAt: '2026-01-01T00:00:00.000Z',
    },
    bindings: {
      baseline: bindings.baseline,
      candidate: bindings.candidate,
      hostId: 'codex',
      hostVersion: 'codex-test 1.0.0',
      modelId: 'test-model',
    },
    contractConsistency: 'consistent',
    validationErrors: [],
    rerunAllArms: false,
    result: 'measured',
    arms: buildArmReports(contract, bindings, plans, byTrial),
    negativeTransfer: negativeTransferSection(plans, byTrial),
    inconclusive: collectInconclusive(plans, byTrial),
    notes: [],
    ...overrides,
  };
  const path = join(directory, 'value-report.json');
  writeFileSync(path, `${JSON.stringify(report, null, 2)}\n`);
  return path;
}

/** Persist the value report plus its release binding so finalization/resume can re-prove it. */
export function writeValueEvidenceCore(
  directory: string,
  candidateSha256: string,
  head: string,
  candidatePath: string,
): void {
  const contract = loadValueContract();
  const reportPath = writeValueReportCore(directory, {}, candidateSha256, head, candidatePath);
  writeReleaseValueEvidence(directory, {
    schemaVersion: 2,
    reportPath,
    candidateSha256,
    head,
    corpusDigest: contract.corpusDigest,
    evaluatorContractSha256: contract.evaluatorContractSha256,
    reportSha256: valueReportFileSha256(reportPath),
  });
}
