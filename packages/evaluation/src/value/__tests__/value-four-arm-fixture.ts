import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readNpmPackageTarball } from '../../../../../scripts/release/package/npm-tarball.js';
import { tarGzip } from '../../__tests__/tarball-fixture.js';
import { loadValueContract, sha256Hex, type ValueContract } from '../contract/value-contract.js';
import type { ValueOutcome, ValueReasonCode } from '../contract/value-contract-types.js';
import { type ValueRunBindings, valueArmBinding } from '../execution/value-arms.js';
import type { ValueTrialPlan } from '../execution/value-plan.js';
import {
  buildTrialRecordBase,
  type ValueCheckResult,
  type ValueTrialRecord,
} from '../execution/value-record.js';
import { recordCost } from '../reporting/value-cost.js';
import { isProductOutcome } from '../reporting/value-outcomes.js';

/**
 * A frozen copy of the live value contract for report tests. The real corpus stays `proposed`
 * until WP0 freezes it, and a proposed contract can never yield a `measured` report; tests that
 * exercise the measured path bind this internally consistent frozen contract instead. The corpus
 * digest is recomputed from the frozen corpus so records built from it stay drift-free.
 */
export function makeFrozenContract(): ValueContract {
  const base = loadValueContract();
  const corpus = structuredClone(base.corpus);
  corpus.freeze = { ...corpus.freeze, status: 'frozen', frozenAt: '2026-01-01T00:00:00.000Z' };
  return { ...base, corpus, corpusDigest: sha256Hex(JSON.stringify(corpus)) };
}

/** Two distinct minimal tarballs standing in for the independent baseline and final candidate. */
export function makeArtifactBindings(directory: string): {
  bindings: ValueRunBindings;
  options: {
    baselineArtifact: string;
    baselineSha256: string;
    candidateArtifact: string;
    candidateSha256: string;
  };
} {
  const baselineArtifact = join(directory, 'baseline.tgz');
  const candidateArtifact = join(directory, 'candidate.tgz');
  writeFileSync(
    baselineArtifact,
    tarGzip([{ path: 'package/package.json', content: '{"name":"baseline-fixture"}' }]),
  );
  writeFileSync(
    candidateArtifact,
    tarGzip([{ path: 'package/package.json', content: '{"name":"candidate-fixture"}' }]),
  );
  const baselineSha256 = readNpmPackageTarball(baselineArtifact).sha256;
  const candidateSha256 = readNpmPackageTarball(candidateArtifact).sha256;
  return {
    bindings: {
      baseline: { path: baselineArtifact, sha256: baselineSha256 },
      candidate: { path: candidateArtifact, sha256: candidateSha256 },
    },
    options: { baselineArtifact, baselineSha256, candidateArtifact, candidateSha256 },
  };
}

export function makeTrialRecord(input: {
  contract: ValueContract;
  bindings: ValueRunBindings;
  plan: ValueTrialPlan;
  outcome?: ValueOutcome;
  reasonCode?: ValueReasonCode | null;
  overrides?: Partial<ValueTrialRecord>;
}): ValueTrialRecord {
  const outcome = input.outcome ?? 'passed';
  const reasonCode =
    input.reasonCode !== undefined
      ? input.reasonCode
      : isProductOutcome(outcome)
        ? null
        : outcome.startsWith('evaluator-')
          ? 'oracle-missing'
          : 'transport-unavailable';
  const timestamp = new Date().toISOString();
  const product = isProductOutcome(outcome);
  const cell = input.contract.corpus.cells.find((item) => item.id === input.plan.cellId);
  const expectedChecks = cell?.oracle.deterministic?.checks ?? [];
  // A product record must carry the cell's full deterministic check set and captured evidence;
  // non-product records honestly leave them empty because the trial never reached evaluation.
  const checks: ValueCheckResult[] = product
    ? expectedChecks.map((check, index) => ({
        id: check.id,
        kind: check.kind,
        passed: outcome === 'passed' || index > 0,
      }))
    : [];
  const evidence = product
    ? {
        finalResponseSha256: sha256Hex(`${input.plan.trialId} final response`),
        transcriptSha256: sha256Hex(`${input.plan.trialId} transcript`),
      }
    : { finalResponseSha256: null, transcriptSha256: null };
  return {
    ...buildTrialRecordBase({
      plan: input.plan,
      contract: input.contract,
      bindings: input.bindings,
      armBinding: valueArmBinding(input.plan.armId, input.bindings),
      hostId: 'codex',
      hostVersion: 'codex-test 1.0.0',
      modelId: 'test-model',
      modelVersion: 'not-measured',
    }),
    evaluatedAt: timestamp,
    startedAt: timestamp,
    finishedAt: timestamp,
    outcome,
    reasonCode,
    termination: isProductOutcome(outcome) ? 'completed' : 'transport-failure',
    attempts: 1,
    transportFailures: 0,
    cost: recordCost({
      elapsedMs: 100,
      hostCalls: 1,
      toolCalls: 1,
      judgeCalls: 0,
      inputTokens: 10,
      outputTokens: 5,
    }),
    checks,
    judge: null,
    evidence,
    ...input.overrides,
  };
}
