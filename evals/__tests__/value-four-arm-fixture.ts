import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  type ValueRunBindings,
  valueArmBinding,
} from '../../scripts/evaluation/value/value-arms.js';
import type { ValueContract } from '../../scripts/evaluation/value/value-contract.js';
import type {
  ValueOutcome,
  ValueReasonCode,
} from '../../scripts/evaluation/value/value-contract-types.js';
import { recordCost } from '../../scripts/evaluation/value/value-cost.js';
import { isProductOutcome } from '../../scripts/evaluation/value/value-outcomes.js';
import type { ValueTrialPlan } from '../../scripts/evaluation/value/value-plan.js';
import {
  buildTrialRecordBase,
  type ValueTrialRecord,
} from '../../scripts/evaluation/value/value-record.js';
import { readNpmPackageTarball } from '../../scripts/release/npm-tarball.js';
import { tarGzip } from './tarball-fixture.js';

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
    checks: [],
    judge: null,
    evidence: { finalResponseSha256: null, transcriptSha256: null },
    ...input.overrides,
  };
}
