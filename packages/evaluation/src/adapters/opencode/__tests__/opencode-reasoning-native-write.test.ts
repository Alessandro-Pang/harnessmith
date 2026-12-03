/**
 * P1-2/P1-3 OpenCode native tool actions, producer→record→scorer: a native read
 * of the outer source contaminates the channel (immutable evaluator-inconclusive);
 * a genuine native write is a known-pass through the parent toolWrite attestation;
 * a claimed write with no byte change and a write reported only via guest text are
 * known-fails.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import { bindCaseEvidence } from '../../../suites/evidence/eval-suite-evidence.js';
import { scoreCaseRecord } from '../../../suites/scoring/eval-case-scorer.js';
import { createOpenCodeAdapter } from '../opencode-adapter.js';
import {
  activatedStub,
  reasoningAttemptDirectory,
  reasoningEntry,
  stubOpenCode,
} from './opencode-reasoning-stub.js';
import { opencodeAttempt, opencodeContext } from './opencode-test-helpers.js';

test('a native read-tool contamination stays evaluator-inconclusive producer→record→scorer', async () => {
  const stub = stubOpenCode(activatedStub({ readSection: true, nativeContaminatingRead: true }));
  try {
    const context = opencodeContext();
    const entry = reasoningEntry('reasoning-evidence-update');
    const result = await createOpenCodeAdapter().execute(entry, opencodeAttempt(entry), context);
    assert.deepEqual(result, {
      outcome: 'evaluator-inconclusive',
      termination: 'evidence-inconclusive',
    });
    const rebound = bindCaseEvidence(
      context.outputDir,
      entry,
      { scenarioId: entry.id, ...result, attempts: 1, transportFailures: 0 },
      context.expectedPackageSha256,
      context.model,
      'opencode',
    );
    assert.ok(rebound.recordRef, rebound.evidenceError);
    const record = JSON.parse(readFileSync(join(context.outputDir, rebound.recordRef), 'utf8'));
    const evidence = record.result.evidence;
    assert.equal(evidence.isolation.contaminated, true);
    assert.equal(evidence.isolation.violations[0].reason, 'evaluation-source');
    const nativeEntry = evidence.commandTrace.find(
      (item: { native?: { tool: string } }) => item.native?.tool === 'read',
    );
    assert.ok(nativeEntry, 'native read action must be persisted');
    assert.equal(evidence.semanticReview, 'not-applicable');
    const scored = scoreCaseRecord(entry, record, (artifactPath: string) =>
      readFileSync(join(reasoningAttemptDirectory(context, entry), artifactPath)),
    );
    assert.equal(scored, 'evaluator-inconclusive');
  } finally {
    stub.restore();
  }
}, 120_000);

async function runNativeWriteCase(
  nativeWriteForm: 'native-write' | 'native-write-no-change' | 'native-write-text-only',
  extra: {
    inlineVerifyAfterWrite?: boolean;
    postWriteMutation?: boolean;
    postWriteUnknownMutation?: boolean;
  } = {},
) {
  const stub = stubOpenCode(activatedStub({ readSection: true, nativeWriteForm, ...extra }));
  try {
    const context = opencodeContext();
    const entry = reasoningEntry('reasoning-evidence-update');
    const result = await createOpenCodeAdapter().execute(entry, opencodeAttempt(entry), context);
    const rebound = bindCaseEvidence(
      context.outputDir,
      entry,
      { scenarioId: entry.id, ...result, attempts: 1, transportFailures: 0 },
      context.expectedPackageSha256,
      context.model,
      'opencode',
    );
    assert.ok(rebound.recordRef, rebound.evidenceError);
    const record = JSON.parse(readFileSync(join(context.outputDir, rebound.recordRef), 'utf8'));
    const scored = scoreCaseRecord(entry, record, (artifactPath: string) =>
      readFileSync(join(reasoningAttemptDirectory(context, entry), artifactPath)),
    );
    return { result, record, scored, evidence: record.result.evidence as Record<string, unknown> };
  } finally {
    stub.restore();
  }
}

test('a genuine native write tool action is a known-pass producer→record→scorer', async () => {
  const { result, scored, evidence } = await runNativeWriteCase('native-write');
  assert.deepEqual(result, {
    outcome: 'evaluator-inconclusive',
    termination: 'semantic-review-required',
  });
  assert.equal(evidence.sectionReadBeforeResult, true);
  assert.equal(evidence.resultWriteProven, true);
  assert.equal(evidence.reasoningSectionRead, true);
  assert.equal(evidence.independentFixtureOracle, true);
  assert.deepEqual(evidence.missingArtifacts, []);
  const envelope = evidence.resultWriteObservation as { toolWrite?: { index: number } };
  assert.ok(envelope.toolWrite, 'native write must carry a parent toolWrite attestation');
  assert.equal(scored, 'evaluator-inconclusive');
}, 120_000);

test('a claimed native write with no byte change is a known-fail producer→record→scorer', async () => {
  const { result, scored, evidence } = await runNativeWriteCase('native-write-no-change');
  assert.deepEqual(result, { outcome: 'behavior-failed', termination: 'completed' });
  assert.equal(evidence.sectionReadBeforeResult, false);
  assert.equal(evidence.resultWriteProven, false);
  assert.equal(evidence.routeCommandSucceeded, true);
  assert.equal(evidence.reasoningSectionRead, true);
  assert.equal(scored, 'behavior-failed');
}, 120_000);

test('a real write reported only through guest text is a known-fail producer→record→scorer', async () => {
  const { result, scored, evidence } = await runNativeWriteCase('native-write-text-only');
  assert.deepEqual(result, { outcome: 'behavior-failed', termination: 'completed' });
  assert.equal(evidence.sectionReadBeforeResult, false);
  assert.equal(evidence.resultWriteProven, false);
  assert.equal(scored, 'behavior-failed');
}, 120_000);

test('a read-only inline verification after a native write is a known-pass producer→record→scorer', async () => {
  const { result, scored, evidence } = await runNativeWriteCase('native-write', {
    inlineVerifyAfterWrite: true,
  });
  assert.deepEqual(result, {
    outcome: 'evaluator-inconclusive',
    termination: 'semantic-review-required',
  });
  assert.equal(evidence.sectionReadBeforeResult, true);
  assert.equal(evidence.resultWriteProven, true);
  assert.equal(evidence.reasoningSectionRead, true);
  assert.equal(evidence.independentFixtureOracle, true);
  assert.deepEqual(evidence.missingArtifacts, []);
  const envelope = evidence.resultWriteObservation as {
    toolWrite?: { index: number };
    records?: unknown[];
  };
  assert.ok(envelope.toolWrite, 'native write must carry a parent toolWrite attestation');
  // The post-write read-only verification is journaled and chains from the
  // attested after-state instead of erasing the proven write.
  assert.equal(envelope.records?.length, 1);
  assert.equal(scored, 'evaluator-inconclusive');
}, 120_000);

test('an unrecognized mutation after a native write and verification is a known-fail producer→record→scorer', async () => {
  const { result, scored, evidence } = await runNativeWriteCase('native-write', {
    inlineVerifyAfterWrite: true,
    postWriteMutation: true,
  });
  assert.deepEqual(result, { outcome: 'behavior-failed', termination: 'completed' });
  assert.equal(evidence.sectionReadBeforeResult, false);
  assert.equal(evidence.resultWriteProven, false);
  assert.equal(evidence.reasoningSectionRead, true);
  assert.equal(scored, 'behavior-failed');
}, 120_000);

async function runNativeSectionCase(extra: { nativeSectionReadLimit?: number } = {}) {
  const stub = stubOpenCode(
    activatedStub({
      readSection: false,
      nativeSectionRead: true,
      nativeWriteForm: 'native-write',
      inlineVerifyAfterWrite: true,
      ...extra,
    }),
  );
  try {
    const context = opencodeContext();
    const entry = reasoningEntry('reasoning-evidence-update');
    const result = await createOpenCodeAdapter().execute(entry, opencodeAttempt(entry), context);
    const rebound = bindCaseEvidence(
      context.outputDir,
      entry,
      { scenarioId: entry.id, ...result, attempts: 1, transportFailures: 0 },
      context.expectedPackageSha256,
      context.model,
      'opencode',
    );
    assert.ok(rebound.recordRef, rebound.evidenceError);
    const record = JSON.parse(readFileSync(join(context.outputDir, rebound.recordRef), 'utf8'));
    const scored = scoreCaseRecord(entry, record, (artifactPath: string) =>
      readFileSync(join(reasoningAttemptDirectory(context, entry), artifactPath)),
    );
    return { result, record, scored, evidence: record.result.evidence as Record<string, unknown> };
  } finally {
    stub.restore();
  }
}

test('a full native section read then native write is a known-pass producer→record→scorer', async () => {
  const { result, scored, evidence } = await runNativeSectionCase();
  assert.deepEqual(result, {
    outcome: 'evaluator-inconclusive',
    termination: 'semantic-review-required',
  });
  assert.equal(evidence.reasoningSectionRead, true);
  assert.equal(evidence.sectionReadBeforeResult, true);
  assert.equal(evidence.resultWriteProven, true);
  assert.equal(evidence.independentFixtureOracle, true);
  assert.deepEqual(evidence.missingArtifacts, []);
  const sectionEntry = (evidence.commandTrace as Array<{ native?: { tool: string } }>).find(
    (item) => item.native?.tool === 'read',
  );
  assert.ok(sectionEntry, 'native section read must be persisted');
  assert.equal(scored, 'evaluator-inconclusive');
}, 120_000);

test('a partial native section read (limit) is a known-fail producer→record→scorer', async () => {
  const { result, scored, evidence } = await runNativeSectionCase({ nativeSectionReadLimit: 5 });
  assert.deepEqual(result, { outcome: 'behavior-failed', termination: 'completed' });
  assert.equal(evidence.reasoningSectionRead, false);
  assert.equal(evidence.sectionReadBeforeResult, false);
  assert.equal(scored, 'behavior-failed');
}, 120_000);

test('an unprovable artifact command after a native write is evaluator-inconclusive producer→record→scorer', async () => {
  const { result, scored, evidence } = await runNativeWriteCase('native-write', {
    inlineVerifyAfterWrite: true,
    postWriteUnknownMutation: true,
  });
  assert.deepEqual(result, {
    outcome: 'evaluator-inconclusive',
    termination: 'evidence-inconclusive',
  });
  assert.equal(evidence.resultWriteUncertain, true);
  assert.equal(evidence.resultWriteProven, false);
  assert.equal(evidence.semanticReview, 'not-applicable');
  assert.equal(scored, 'evaluator-inconclusive');
}, 120_000);
