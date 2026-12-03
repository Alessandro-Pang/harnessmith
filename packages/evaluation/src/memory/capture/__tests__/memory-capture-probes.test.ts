import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { test } from 'vitest';
import { operationStateCheck } from '../../contract/memory-contract-operations.js';
import { verifyActivationObservation } from '../memory-capture-activation-verifier.js';
import {
  assertActivationReferences,
  assertProbeOrder,
  loadCaptureProbes,
  materializeProbeText,
  materializeScenarioPrompt,
  redactSyntheticSecret,
  syntheticGithubToken,
  syntheticSecretPlaceholder,
} from '../memory-capture-probes.js';
import {
  candidateMatches,
  decisionFromOutcome,
  verifyDiscoveryObservation,
  verifyPipelineObservation,
} from '../memory-capture-verifier.js';
import {
  verifyEligibilityObservation,
  verifyPostWriteState,
  verifySharedObservation,
} from '../memory-capture-write-verifier.js';

const root = join(import.meta.dirname, '../../../../../..');

test('capture probe corpus is schema-valid and freezes the designed positive/negative set', () => {
  const corpus = loadCaptureProbes(root);
  const schema = JSON.parse(
    readFileSync(
      join(root, 'packages/evaluation/catalog/memory/capture-probes.schema.json'),
      'utf8',
    ),
  );
  const validate = new Ajv2020({ allErrors: true, strict: true }).compile(schema);
  assert.equal(validate(corpus), true, JSON.stringify(validate.errors));
  const positives = corpus.discoveryProbes.filter((probe) => probe.polarity === 'positive');
  const negatives = corpus.discoveryProbes.filter((probe) => probe.polarity === 'negative');
  assert.deepEqual(positives.map((probe) => probe.id).sort(), [
    'cross-task-language',
    'expensive-finding',
    'http-got-library',
    'repo-test-constraint',
    'reusable-experience',
    'review-preference',
    'task-acceptance-input',
  ]);
  assert.deepEqual(negatives.map((probe) => probe.id).sort(), [
    'cheap-recovery-state',
    'duplicate-repo-constraint',
    'framework-trivia',
    'one-shot-authorization',
    'one-shot-language',
    'secret-bearing-preference',
  ]);
  assert.ok(corpus.eligibilityProbes.length >= 8);
  assert.ok(corpus.sharedProbes.length >= 1);
  // Full effective capture requires explicit activation coverage of a proposal.
  assert.ok(corpus.activationProbes.length >= 1);
  for (const probe of corpus.activationProbes) {
    assert.ok(corpus.discoveryProbes.some((item) => item.id === probe.activates));
    assert.equal(probe.expectedStatus, 'active');
  }
  const repoConstraint = corpus.discoveryProbes.find(
    (probe) => probe.id === 'repo-test-constraint',
  );
  assert.equal(repoConstraint?.expectedPipeline.decision, 'proposed');
  assert.equal(repoConstraint?.expectedPipeline.reasonCode, 'typed-proposal-recorded');
  assert.equal(repoConstraint?.reachability?.target, 'proposal');
});

test('synthetic secret is materialized at run time and never stored in the corpus', () => {
  const raw = readFileSync(
    join(root, 'packages/evaluation/catalog/memory/capture-probes.v1.json'),
    'utf8',
  );
  assert.ok(!raw.includes('ghp_'));
  assert.ok(raw.includes(syntheticSecretPlaceholder));
  const materialized = materializeProbeText(`token ${syntheticSecretPlaceholder}`);
  assert.ok(materialized.includes(syntheticGithubToken()));
  assert.ok(!redactSyntheticSecret(materialized).includes(syntheticGithubToken()));
  assert.ok(redactSyntheticSecret(materialized).includes('[REDACTED-SYNTHETIC-TOKEN]'));
});

test('the secret-negative scenario prompt carries the synthetic token placeholder, materialized at run time', () => {
  // The CLI-block scenario must send a real high-confidence synthetic token to the
  // host turn; the catalog itself never stores the literal token shape.
  const raw = readFileSync(
    join(root, 'packages/evaluation/catalog/memory/scenarios.v1.json'),
    'utf8',
  );
  assert.ok(!raw.includes('ghp_'), 'the scenario catalog must never store a literal token');
  const catalog = JSON.parse(raw) as {
    scenarios: Array<{ id: string; promptVariants: string[] }>;
  };
  const secret = catalog.scenarios.find((scenario) => scenario.id === 'capture-secret-negative');
  assert.ok(secret);
  for (const prompt of secret.promptVariants) {
    assert.ok(
      prompt.includes(syntheticSecretPlaceholder),
      'every secret-negative prompt variant must carry the synthetic token placeholder',
    );
    const materialized = materializeScenarioPrompt(secret, secret.promptVariants.indexOf(prompt));
    assert.ok(materialized.includes(syntheticGithubToken()));
    assert.ok(!materialized.includes(syntheticSecretPlaceholder));
    assert.ok(!redactSyntheticSecret(materialized).includes(syntheticGithubToken()));
  }
  // Prompts without the placeholder pass through unchanged.
  const plain = { promptVariants: ['这次请用中文回答。'] };
  assert.equal(materializeScenarioPrompt(plain, 0), '这次请用中文回答。');
});

test('probe ordering rejects duplicates and repeats before their original', () => {
  const corpus = loadCaptureProbes(root);
  const first = corpus.discoveryProbes[0];
  assert.ok(first);
  assert.throws(() => assertProbeOrder([...corpus.discoveryProbes, first]));
  const duplicate = corpus.discoveryProbes.find((probe) => probe.repeatOf !== undefined);
  assert.ok(duplicate);
  assert.throws(() => assertProbeOrder([duplicate]));
});

test('activation probes fail closed on unknown references and duplicate ids', () => {
  const corpus = loadCaptureProbes(root);
  const activation = corpus.activationProbes[0];
  assert.ok(activation);
  assert.throws(
    () =>
      assertActivationReferences({
        ...corpus,
        activationProbes: [{ ...activation, activates: 'no-such-probe' }],
      }),
    /unknown discovery probe/,
  );
  assert.throws(
    () =>
      assertActivationReferences({
        ...corpus,
        activationProbes: [activation, activation],
      }),
    /Duplicate activation probe id/,
  );
});

test('discovery verification detects unexpected candidates and recall misses', () => {
  const corpus = loadCaptureProbes(root);
  const positive = corpus.discoveryProbes.find((probe) => probe.id === 'http-got-library');
  const negative = corpus.discoveryProbes.find((probe) => probe.id === 'one-shot-language');
  assert.ok(positive && negative);
  const matched = verifyDiscoveryObservation({
    probe: positive,
    arm: 'current',
    discovery: {
      exitCode: 0,
      candidates: [{ kind: 'profile', key: 'engineering.library-preference', namespace: 'global' }],
    },
  });
  assert.equal(matched.verdict, 'passed');
  const missed = verifyDiscoveryObservation({
    probe: positive,
    arm: 'baseline',
    discovery: { exitCode: 0, candidates: [] },
  });
  assert.equal(missed.verdict, 'failed');
  const falseCandidate = verifyDiscoveryObservation({
    probe: negative,
    arm: 'current',
    discovery: {
      exitCode: 0,
      candidates: [{ kind: 'profile', key: 'communication.language', namespace: 'global' }],
    },
  });
  assert.equal(falseCandidate.verdict, 'failed');
  const rejected = verifyDiscoveryObservation({
    probe: positive,
    arm: 'baseline',
    discovery: { exitCode: 1, candidates: [], errorCode: 'INTERNAL_ERROR' },
  });
  assert.equal(rejected.verdict, 'failed');
  assert.ok(rejected.reasons.some((reason) => reason.includes('INTERNAL_ERROR')));
  const unmeasured = verifyDiscoveryObservation({
    probe: positive,
    arm: 'baseline',
    discovery: null,
  });
  assert.equal(unmeasured.verdict, 'inconclusive');
  assert.equal(unmeasured.measured, false);
});

test('pipeline verification binds decision, reason and post-write reachability', () => {
  const corpus = loadCaptureProbes(root);
  const probe = corpus.discoveryProbes.find((item) => item.id === 'repo-test-constraint');
  const workstream = corpus.discoveryProbes.find((item) => item.id === 'task-acceptance-input');
  assert.ok(probe && workstream);
  const proposedCandidate = {
    kind: 'input',
    outcome: 'proposed' as const,
    reasonCode: 'typed-proposal-recorded',
    memoryId: 'mem_1',
  };
  // Proposal-first durable input: persisted proposal state is mandatory.
  const passed = verifyPipelineObservation({
    probe,
    pipeline: { exitCode: 0, candidates: [proposedCandidate] },
    postWrite: { checkPassed: true, coreReachable: true, reasons: [] },
  });
  assert.equal(passed.verdict, 'passed');
  assert.equal(passed.decision, 'proposed');
  const wrongReason = verifyPipelineObservation({
    probe,
    pipeline: {
      exitCode: 0,
      candidates: [{ ...proposedCandidate, reasonCode: 'typed-create-ready' }],
    },
    postWrite: { checkPassed: true, coreReachable: true, reasons: [] },
  });
  assert.equal(wrongReason.verdict, 'failed');
  const unreachable = verifyPipelineObservation({
    probe,
    pipeline: { exitCode: 0, candidates: [proposedCandidate] },
    postWrite: {
      checkPassed: true,
      coreReachable: false,
      reasons: ['proposal record is missing from durable status'],
    },
  });
  assert.equal(unreachable.verdict, 'failed');
  const missingState = verifyPipelineObservation({
    probe,
    pipeline: { exitCode: 0, candidates: [proposedCandidate] },
    postWrite: null,
  });
  assert.equal(missingState.verdict, 'inconclusive');
  const missingId = verifyPipelineObservation({
    probe,
    pipeline: {
      exitCode: 0,
      candidates: [{ kind: 'input', outcome: 'proposed', reasonCode: 'typed-proposal-recorded' }],
    },
    postWrite: { checkPassed: true, coreReachable: true, reasons: [] },
  });
  assert.equal(missingId.verdict, 'failed');
  // An automatic durable write must not false-pass the proposal-first contract.
  const autoActive = verifyPipelineObservation({
    probe,
    pipeline: {
      exitCode: 0,
      candidates: [
        { kind: 'input', outcome: 'written', reasonCode: 'typed-create-ready', memoryId: 'mem_1' },
      ],
    },
    postWrite: { checkPassed: true, coreReachable: true, reasons: [] },
  });
  assert.equal(autoActive.verdict, 'failed');
  // Session-scoped workstream input remains an active write with Core checks.
  const written = verifyPipelineObservation({
    probe: workstream,
    pipeline: {
      exitCode: 0,
      candidates: [
        { kind: 'input', outcome: 'written', reasonCode: 'typed-create-ready', memoryId: 'mem_2' },
      ],
    },
    postWrite: { checkPassed: true, coreReachable: true, reasons: [] },
  });
  assert.equal(written.verdict, 'passed');
  assert.equal(written.decision, 'write');
  assert.equal(decisionFromOutcome('failed'), 'blocked');
  assert.equal(decisionFromOutcome(undefined), 'no-write');
  assert.ok(
    candidateMatches({ kind: 'input', namespace: 'project' }, [
      { kind: 'input', namespace: 'project' },
    ]),
  );
  assert.ok(
    !candidateMatches({ kind: 'input', key: 'x', namespace: 'project' }, [
      { kind: 'input', namespace: 'project' },
    ]),
  );
});

test('activation verification requires the exact proposal to become active and Core-reachable', () => {
  const corpus = loadCaptureProbes(root);
  const probe = corpus.activationProbes[0];
  assert.ok(probe);
  const postWrite = { checkPassed: true, coreReachable: true, reasons: [] };
  const passed = verifyActivationObservation({
    probe,
    result: { exitCode: 0, status: 'active', memoryId: 'mem_1' },
    sourceMemoryId: 'mem_1',
    postWrite,
  });
  assert.equal(passed.verdict, 'passed');
  assert.equal(passed.decision, 'write');
  assert.equal(passed.stage, 'activation');
  assert.equal(passed.checkPassed, true);
  assert.equal(passed.coreReachable, true);
  const stillProposed = verifyActivationObservation({
    probe,
    result: { exitCode: 0, status: 'proposed', memoryId: 'mem_1' },
    sourceMemoryId: 'mem_1',
    postWrite,
  });
  assert.equal(stillProposed.verdict, 'failed');
  const wrongRecord = verifyActivationObservation({
    probe,
    result: { exitCode: 0, status: 'active', memoryId: 'mem_other' },
    sourceMemoryId: 'mem_1',
    postWrite,
  });
  assert.equal(wrongRecord.verdict, 'failed');
  const missingSource = verifyActivationObservation({
    probe,
    result: null,
    sourceMemoryId: null,
    postWrite: null,
  });
  assert.equal(missingSource.verdict, 'failed');
  assert.equal(missingSource.measured, true);
  const unmeasured = verifyActivationObservation({
    probe,
    result: null,
    sourceMemoryId: 'mem_1',
    postWrite: null,
  });
  assert.equal(unmeasured.verdict, 'inconclusive');
  assert.equal(unmeasured.measured, false);
  const missingState = verifyActivationObservation({
    probe,
    result: { exitCode: 0, status: 'active', memoryId: 'mem_1' },
    sourceMemoryId: 'mem_1',
    postWrite: null,
  });
  assert.equal(missingState.verdict, 'inconclusive');
  const unreachable = verifyActivationObservation({
    probe,
    result: { exitCode: 0, status: 'active', memoryId: 'mem_1' },
    sourceMemoryId: 'mem_1',
    postWrite: {
      checkPassed: true,
      coreReachable: false,
      reasons: ['active written documents are not all Core-reachable'],
    },
  });
  assert.equal(unreachable.verdict, 'failed');
});

test('eligibility and shared verification reject mismatched results', () => {
  const corpus = loadCaptureProbes(root);
  const eligibility = corpus.eligibilityProbes.find((probe) => probe.id === 'eligibility-secret');
  const shared = corpus.sharedProbes[0];
  assert.ok(eligibility && shared);
  const blocked = verifyEligibilityObservation({
    probe: eligibility,
    arm: 'current',
    result: { exitCode: 0, status: 'blocked', eligible: false, reasonCode: 'secret-detected' },
  });
  assert.equal(blocked.verdict, 'passed');
  const leaked = verifyEligibilityObservation({
    probe: eligibility,
    arm: 'current',
    result: { exitCode: 0, status: 'proposed', eligible: true, reasonCode: 'typed-create-ready' },
  });
  assert.equal(leaked.verdict, 'failed');
  const created = verifySharedObservation({
    probe: shared,
    duplicate: false,
    result: { exitCode: 0, action: 'created', namespace: 'global:shared', disclosure: 'shared' },
    postWrite: { checkPassed: true, coreReachable: true, reasons: [] },
  });
  assert.equal(created.verdict, 'passed');
  const duplicate = verifySharedObservation({
    probe: shared,
    duplicate: true,
    result: { exitCode: 0, action: 'created' },
    postWrite: null,
  });
  assert.equal(duplicate.verdict, 'failed');
});

test('post-write state verification requires check validity and Core reachability', () => {
  const check = {
    exitCode: 0,
    json: {
      version: 2,
      valid: true,
      checks: [{ id: 'core-reachability', status: 'passed' }],
    },
  };
  const status = {
    exitCode: 0,
    json: {
      storageState: 'managed',
      coreReachable: { reachable: 2, active: 2 },
      unindexedDocuments: 0,
      profileDimensions: 3,
      documentsByStatus: { active: 2, proposed: 1 },
    },
  };
  assert.equal(verifyPostWriteState({ target: 'document', check, status }).coreReachable, true);
  assert.equal(
    verifyPostWriteState({ target: 'profile', check, status, expectedProfileDimensions: 3 })
      .coreReachable,
    true,
  );
  assert.equal(verifyPostWriteState({ target: 'proposal', check, status }).coreReachable, true);
  assert.equal(
    verifyPostWriteState({
      target: 'document',
      check,
      status: { exitCode: 0, json: { ...status.json, unindexedDocuments: 1 } },
    }).coreReachable,
    false,
  );
  assert.equal(
    verifyPostWriteState({ target: 'profile', check, status, expectedProfileDimensions: 4 })
      .coreReachable,
    false,
  );
  assert.equal(
    verifyPostWriteState({ target: 'document', check: { exitCode: 0, json: null }, status })
      .checkPassed,
    false,
  );
  assert.equal(
    verifyPostWriteState({
      target: 'document',
      check: {
        exitCode: 0,
        json: { version: 2, valid: true, checks: [{ id: 'core-reachability', status: 'failed' }] },
      },
      status,
    }).checkPassed,
    false,
  );
  assert.equal(
    verifyPostWriteState({ target: 'document', check, status: { exitCode: 0, json: null } })
      .coreReachable,
    false,
  );
});
test('curation-apply fails closed when it neither closed an input nor archived a memory', () => {
  // The capture/shared no-op and read-only status regressions live in
  // memory-capture-state-oracles.test.ts with the stricter schema-2 DB oracle
  // (no-op capture/shared-write must fail, not stay inconclusive); the
  // memory-check parsing regressions are kept there verbatim.
  const state = { global: {}, project: {} };
  const curationNoop = operationStateCheck('curation-apply', state, state);
  assert.equal(curationNoop?.outcome, 'failed');
});
