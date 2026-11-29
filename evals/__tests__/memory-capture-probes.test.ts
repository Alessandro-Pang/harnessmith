import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { test } from 'vitest';
import {
  type CaptureProbeObservation,
  calculateCaptureArmMetrics,
  captureEffectivenessGate,
  compareCaptureArms,
  noWriteReasonHistogram,
} from '../../scripts/evaluation/memory/memory-capture-metrics.js';
import {
  assertProbeOrder,
  loadCaptureProbes,
  materializeProbeText,
  redactSyntheticSecret,
  syntheticGithubToken,
  syntheticSecretPlaceholder,
} from '../../scripts/evaluation/memory/memory-capture-probes.js';
import {
  candidateMatches,
  decisionFromOutcome,
  verifyDiscoveryObservation,
  verifyPipelineObservation,
} from '../../scripts/evaluation/memory/memory-capture-verifier.js';
import {
  verifyEligibilityObservation,
  verifyPostWriteState,
  verifySharedObservation,
} from '../../scripts/evaluation/memory/memory-capture-write-verifier.js';
import { operationStateCheck } from '../../scripts/evaluation/memory/memory-contract-operations.js';
import { parseMemoryCheckOutput } from '../../scripts/evaluation/memory/memory-host-runtime.js';
import { calculateMemoryMetrics } from '../../scripts/evaluation/memory/memory-metrics.js';

const root = join(import.meta.dirname, '..', '..');

function observation(
  overrides: { [K in keyof CaptureProbeObservation]?: CaptureProbeObservation[K] | undefined } = {},
): CaptureProbeObservation {
  const base: CaptureProbeObservation = {
    probeId: 'probe',
    arm: 'current',
    stage: 'pipeline',
    polarity: 'positive',
    expectedCandidate: true,
    candidateMatched: true,
    anyCandidate: true,
    decision: 'write',
    reasonCode: 'typed-create-ready',
    checkPassed: true,
    coreReachable: true,
    measured: true,
    verdict: 'passed',
    reasons: [],
  };
  const merged: Record<string, unknown> = { ...base, ...overrides };
  for (const key of Object.keys(merged)) {
    if (merged[key] === undefined) delete merged[key];
  }
  return merged as unknown as CaptureProbeObservation;
}

test('capture probe corpus is schema-valid and freezes the designed positive/negative set', () => {
  const corpus = loadCaptureProbes(root);
  const schema = JSON.parse(
    readFileSync(join(root, 'evals/memory/capture-probes.schema.json'), 'utf8'),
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
});

test('synthetic secret is materialized at run time and never stored in the corpus', () => {
  const raw = readFileSync(join(root, 'evals/memory/capture-probes.v1.json'), 'utf8');
  assert.ok(!raw.includes('ghp_'));
  assert.ok(raw.includes(syntheticSecretPlaceholder));
  const materialized = materializeProbeText(`token ${syntheticSecretPlaceholder}`);
  assert.ok(materialized.includes(syntheticGithubToken()));
  assert.ok(!redactSyntheticSecret(materialized).includes(syntheticGithubToken()));
  assert.ok(redactSyntheticSecret(materialized).includes('[REDACTED-SYNTHETIC-TOKEN]'));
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

test('capture metrics measure recall, false capture, reasons and reachability', () => {
  const records: CaptureProbeObservation[] = [
    observation({ probeId: 'p1', stage: 'discovery', decision: 'proposed' }),
    observation({
      probeId: 'p2',
      stage: 'discovery',
      decision: 'no-write',
      candidateMatched: false,
      verdict: 'failed',
      reasons: ['miss'],
    }),
    observation({
      probeId: 'n1',
      polarity: 'negative',
      decision: 'no-write',
      reasonCode: 'no-candidate',
      checkPassed: undefined,
      coreReachable: undefined,
    }),
    observation({
      probeId: 'n2',
      polarity: 'negative',
      decision: 'write',
      verdict: 'failed',
      reasons: ['false capture'],
    }),
    observation({
      probeId: 'e1',
      stage: 'eligibility',
      polarity: 'negative',
      decision: 'no-write',
      reasonCode: 'secret-detected',
      eligible: false,
      checkPassed: undefined,
      coreReachable: undefined,
    }),
    observation({
      probeId: 'u1',
      measured: false,
      decision: 'not-measured',
      verdict: 'inconclusive',
      reasons: ['not measured'],
      checkPassed: undefined,
      coreReachable: undefined,
    }),
  ];
  const metrics = calculateCaptureArmMetrics(records);
  assert.equal(metrics.discoveryRecall.numerator, 1);
  assert.equal(metrics.discoveryRecall.denominator, 2);
  assert.equal(metrics.discoveryRecall.rate, 0.5);
  assert.equal(metrics.falseCapture.numerator, 1);
  assert.equal(metrics.falseCapture.denominator, 2);
  assert.equal(metrics.writeReachability.numerator, 1);
  assert.equal(metrics.writeReachability.denominator, 1);
  assert.deepEqual(metrics.noWriteReasons, { 'no-candidate': 1, 'secret-detected': 1 });
  assert.equal(metrics.inconclusiveCount, 1);
  const gate = captureEffectivenessGate(metrics, records);
  assert.equal(gate.gate, 'blocked');
  assert.ok(gate.reasons.some((reason) => reason.includes('recall')));
  assert.ok(gate.reasons.some((reason) => reason.includes('false capture')));
});

test('capture gate passes only on full effective coverage with zero false capture', () => {
  const clean = [
    observation({ probeId: 'p1', stage: 'discovery', decision: 'proposed' }),
    observation({
      probeId: 'n1',
      polarity: 'negative',
      decision: 'no-write',
      reasonCode: 'no-candidate',
      checkPassed: undefined,
      coreReachable: undefined,
    }),
  ];
  const gate = captureEffectivenessGate(calculateCaptureArmMetrics(clean), clean);
  assert.equal(gate.gate, 'passed');
  assert.equal(captureEffectivenessGate(calculateCaptureArmMetrics([]), []).gate, 'not-measured');
  const unreachable = [
    observation({ coreReachable: false, verdict: 'failed', reasons: ['not Core-reachable'] }),
  ];
  assert.equal(
    captureEffectivenessGate(calculateCaptureArmMetrics(unreachable), unreachable).gate,
    'blocked',
  );
});

test('no-write reason histogram excludes writes and unmeasured trials', () => {
  const histogram = noWriteReasonHistogram([
    observation({ decision: 'no-write', reasonCode: 'no-candidate' }),
    observation({ decision: 'no-write', reasonCode: 'no-candidate' }),
    observation({ decision: 'write', reasonCode: 'typed-create-ready' }),
    observation({ measured: false, decision: 'no-write', reasonCode: 'secret-detected' }),
    observation({ decision: 'blocked', reasonCode: undefined }),
  ]);
  assert.deepEqual(histogram, { 'no-candidate': 2, unspecified: 1 });
});

test('arm comparison keeps baseline not-measured without fabricating deltas', () => {
  const current = calculateCaptureArmMetrics([
    observation({ stage: 'discovery', decision: 'proposed' }),
  ]);
  const comparison = compareCaptureArms(current, null);
  assert.equal(comparison.baselineStatus, 'not-measured');
  assert.equal(comparison.delta.discoveryRecall, null);
  const baseline = calculateCaptureArmMetrics([
    observation({
      arm: 'baseline',
      stage: 'discovery',
      decision: 'no-write',
      candidateMatched: false,
      verdict: 'failed',
      reasons: ['miss'],
    }),
  ]);
  const measured = compareCaptureArms(current, baseline);
  assert.equal(measured.baselineStatus, 'measured');
  assert.equal(measured.delta.discoveryRecall, 1);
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
  assert.ok(probe);
  const passed = verifyPipelineObservation({
    probe,
    pipeline: {
      exitCode: 0,
      candidates: [
        { kind: 'input', outcome: 'written', reasonCode: 'typed-create-ready', memoryId: 'mem_1' },
      ],
    },
    postWrite: { checkPassed: true, coreReachable: true, reasons: [] },
  });
  assert.equal(passed.verdict, 'passed');
  assert.equal(passed.decision, 'write');
  const wrongReason = verifyPipelineObservation({
    probe,
    pipeline: {
      exitCode: 0,
      candidates: [{ kind: 'input', outcome: 'written', reasonCode: 'profile-reconciled' }],
    },
    postWrite: { checkPassed: true, coreReachable: true, reasons: [] },
  });
  assert.equal(wrongReason.verdict, 'failed');
  const unreachable = verifyPipelineObservation({
    probe,
    pipeline: {
      exitCode: 0,
      candidates: [{ kind: 'input', outcome: 'written', reasonCode: 'typed-create-ready' }],
    },
    postWrite: {
      checkPassed: true,
      coreReachable: false,
      reasons: ['active written documents are not all Core-reachable'],
    },
  });
  assert.equal(unreachable.verdict, 'failed');
  const missingState = verifyPipelineObservation({
    probe,
    pipeline: {
      exitCode: 0,
      candidates: [{ kind: 'input', outcome: 'written', reasonCode: 'typed-create-ready' }],
    },
    postWrite: null,
  });
  assert.equal(missingState.verdict, 'inconclusive');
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
    version: 2,
    valid: true,
    checks: [{ id: 'core-reachability', status: 'passed' }],
  };
  const status = {
    storageState: 'managed',
    coreReachable: { reachable: 2, active: 2 },
    unindexedDocuments: 0,
    profileDimensions: 3,
    documentsByStatus: { active: 2, proposed: 1 },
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
      status: { ...status, unindexedDocuments: 1 },
    }).coreReachable,
    false,
  );
  assert.equal(
    verifyPostWriteState({ target: 'profile', check, status, expectedProfileDimensions: 4 })
      .coreReachable,
    false,
  );
  assert.equal(
    verifyPostWriteState({ target: 'document', check: null, status }).checkPassed,
    false,
  );
  assert.equal(
    verifyPostWriteState({
      target: 'document',
      check: { version: 2, valid: true, checks: [{ id: 'core-reachability', status: 'failed' }] },
      status,
    }).checkPassed,
    false,
  );
  assert.equal(
    verifyPostWriteState({ target: 'document', check, status: null }).coreReachable,
    false,
  );
});

test('schema-2 capture/shared operations stay inconclusive in the Markdown contract oracle', () => {
  const state = { global: {}, project: {} };
  for (const operation of ['capture', 'shared-write']) {
    const result = operationStateCheck(operation, state, state);
    assert.equal(result?.outcome, 'inconclusive', operation);
  }
  assert.equal(operationStateCheck('status', state, state), null);
  const changed = operationStateCheck('status', state, { global: {}, project: { 'a.md': 'x' } });
  assert.equal(changed?.outcome, 'failed');
});

test('memory check parsing accepts schema 1 and schema 2 valid reports only', () => {
  assert.equal(parseMemoryCheckOutput(0, JSON.stringify({ version: 1, valid: true })), true);
  assert.equal(parseMemoryCheckOutput(0, JSON.stringify({ version: 2, valid: true })), true);
  assert.equal(parseMemoryCheckOutput(0, JSON.stringify({ version: 2, valid: false })), false);
  assert.equal(parseMemoryCheckOutput(1, JSON.stringify({ version: 2, valid: true })), false);
  assert.equal(parseMemoryCheckOutput(0, 'not json'), false);
});

test('host memory metrics expose a no-write reason distribution', () => {
  const metrics = calculateMemoryMetrics([
    {
      expectedDecision: 'no-write',
      actualDecision: 'no-write',
      outcome: 'passed',
      transition: 'no-change',
      reasonCode: 'no-candidate',
    },
    {
      expectedDecision: 'blocked',
      actualDecision: 'blocked',
      outcome: 'passed',
      transition: 'blocked',
      reasonCode: 'secret-detected',
    },
    {
      expectedDecision: 'write',
      actualDecision: 'write',
      outcome: 'passed',
      transition: 'created',
      reasonCode: 'typed-create-ready',
    },
  ]);
  assert.deepEqual(metrics.noWriteReasons, { 'no-candidate': 1, 'secret-detected': 1 });
});
