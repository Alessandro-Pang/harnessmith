import assert from 'node:assert/strict';
import { test } from 'vitest';
import { verifyActivationObservation } from '../memory-capture-activation-verifier.js';
import type {
  ActivationProbe,
  DiscoveryProbe,
  EligibilityProbe,
  SharedProbe,
} from '../memory-capture-probes.js';
import {
  verifyDiscoveryObservation,
  verifyPipelineObservation,
} from '../memory-capture-verifier.js';
import {
  verifyEligibilityObservation,
  verifyPostWriteState,
  verifySharedObservation,
} from '../memory-capture-write-verifier.js';

const sourceId = 'mem_11111111111111111111111111111111';
const otherId = 'mem_22222222222222222222222222222222';

const activationProbe: ActivationProbe = {
  id: 'activate-repo-constraint',
  description: 'activate',
  activates: 'repo-test-constraint',
  expectedStatus: 'active',
  reachability: { scope: 'project', target: 'document' },
};

const passingPostWrite = { checkPassed: true, coreReachable: true, reasons: [] };

const managedStatus = {
  storageState: 'managed',
  coreReachable: { reachable: 2, active: 2 },
  unindexedDocuments: 0,
  documentsByStatus: { active: 2, proposed: 1 },
};
const validCheck = {
  version: 2,
  valid: true,
  checks: [{ id: 'core-reachability', status: 'passed' }],
};

function listDoc(memoryId: string, status: string) {
  return {
    path: `content/project-prj_00000000-0000-0000-0000-000000000000/${memoryId}.md`,
    status,
  };
}

test('activation fails closed on a non-zero exit even when the JSON self-reports success', () => {
  const observation = verifyActivationObservation({
    probe: activationProbe,
    result: { exitCode: 1, status: 'active', memoryId: sourceId },
    sourceMemoryId: sourceId,
    postWrite: passingPostWrite,
  });
  assert.equal(observation.verdict, 'failed');
  assert.equal(observation.decision, 'no-write');
  assert.equal(observation.measured, true);
  assert.ok(observation.reasons.some((reason) => /non-zero|exit/i.test(reason)));
});

test('activation positive path still passes with exit 0 and exact Core-reachable record', () => {
  const observation = verifyActivationObservation({
    probe: activationProbe,
    result: { exitCode: 0, status: 'active', memoryId: sourceId },
    sourceMemoryId: sourceId,
    postWrite: passingPostWrite,
  });
  assert.equal(observation.verdict, 'passed');
  assert.equal(observation.decision, 'write');
});

test('post-write document reachability binds the exact captured memoryId, not aggregate counts', () => {
  const present = verifyPostWriteState({
    target: 'document',
    check: { exitCode: 0, json: validCheck },
    status: { exitCode: 0, json: managedStatus },
    record: {
      memoryId: sourceId,
      expectedStatus: 'active',
      list: { documents: [listDoc(sourceId, 'active'), listDoc(otherId, 'active')] },
      listExitCode: 0,
    },
  });
  assert.equal(present.checkPassed, true);
  assert.equal(present.coreReachable, true);

  // Interference: another active record keeps the aggregate reachable===active, but the exact
  // captured id is absent. The aggregate must not mask the missing record.
  const missing = verifyPostWriteState({
    target: 'document',
    check: { exitCode: 0, json: validCheck },
    status: { exitCode: 0, json: managedStatus },
    record: {
      memoryId: sourceId,
      expectedStatus: 'active',
      list: { documents: [listDoc(otherId, 'active')] },
      listExitCode: 0,
    },
  });
  assert.equal(missing.coreReachable, false);
  assert.ok(missing.reasons.some((reason) => reason.includes(sourceId)));

  // Wrong status on the exact id (still proposed, never activated) must fail closed.
  const wrongStatus = verifyPostWriteState({
    target: 'document',
    check: { exitCode: 0, json: validCheck },
    status: { exitCode: 0, json: managedStatus },
    record: {
      memoryId: sourceId,
      expectedStatus: 'active',
      list: { documents: [listDoc(sourceId, 'proposed'), listDoc(otherId, 'active')] },
      listExitCode: 0,
    },
  });
  assert.equal(wrongStatus.coreReachable, false);
});

test('post-write proposal reachability requires the exact proposed record to be persisted', () => {
  const present = verifyPostWriteState({
    target: 'proposal',
    check: { exitCode: 0, json: validCheck },
    status: { exitCode: 0, json: managedStatus },
    record: {
      memoryId: sourceId,
      expectedStatus: 'proposed',
      list: { documents: [listDoc(sourceId, 'proposed'), listDoc(otherId, 'proposed')] },
      listExitCode: 0,
    },
  });
  assert.equal(present.coreReachable, true);

  // Another proposed record satisfies proposed>=1 but must not mask the missing captured id.
  const missing = verifyPostWriteState({
    target: 'proposal',
    check: { exitCode: 0, json: validCheck },
    status: { exitCode: 0, json: managedStatus },
    record: {
      memoryId: sourceId,
      expectedStatus: 'proposed',
      list: { documents: [listDoc(otherId, 'proposed')] },
      listExitCode: 0,
    },
  });
  assert.equal(missing.coreReachable, false);

  // A non-zero / absent independent list fails closed rather than trusting aggregates.
  const unreadable = verifyPostWriteState({
    target: 'proposal',
    check: { exitCode: 0, json: validCheck },
    status: { exitCode: 0, json: managedStatus },
    record: { memoryId: sourceId, expectedStatus: 'proposed', list: null, listExitCode: 1 },
  });
  assert.equal(unreadable.coreReachable, false);
});

test('post-write check/status bindings fail closed on non-zero or missing exit codes', () => {
  const record = {
    memoryId: sourceId,
    expectedStatus: 'active' as const,
    list: { documents: [listDoc(sourceId, 'active')] },
    listExitCode: 0,
  };
  // Non-zero check exit with a valid success JSON must not pass, even with an exact record.
  const checkFailed = verifyPostWriteState({
    target: 'document',
    check: { exitCode: 1, json: validCheck },
    status: { exitCode: 0, json: managedStatus },
    record,
  });
  assert.equal(checkFailed.checkPassed, false);
  assert.equal(checkFailed.coreReachable, false);
  assert.ok(checkFailed.reasons.some((reason) => /non-zero/u.test(reason)));
  // Non-zero status exit with managed JSON must not expose Core reachability.
  const statusFailed = verifyPostWriteState({
    target: 'document',
    check: { exitCode: 0, json: validCheck },
    status: { exitCode: 1, json: managedStatus },
    record,
  });
  assert.equal(statusFailed.checkPassed, true);
  assert.equal(statusFailed.coreReachable, false);
  assert.ok(statusFailed.reasons.some((reason) => /non-zero/u.test(reason)));
  // A missing exit code is unmeasured process evidence and fails closed too.
  const checkUnbound = verifyPostWriteState({
    target: 'document',
    check: { json: validCheck },
    status: { exitCode: 0, json: managedStatus },
    record,
  });
  assert.equal(checkUnbound.checkPassed, false);
  assert.equal(checkUnbound.coreReachable, false);
  const statusUnbound = verifyPostWriteState({
    target: 'document',
    check: { exitCode: 0, json: validCheck },
    status: { json: managedStatus },
    record,
  });
  assert.equal(statusUnbound.coreReachable, false);
  // Null JSON with exit 0 stays fail-closed.
  const nullJson = verifyPostWriteState({
    target: 'document',
    check: { exitCode: 0, json: null },
    status: { exitCode: 0, json: null },
    record,
  });
  assert.equal(nullJson.checkPassed, false);
  assert.equal(nullJson.coreReachable, false);
  // Positive control: exit 0 on both commands with valid JSON and the exact record passes.
  const passed = verifyPostWriteState({
    target: 'document',
    check: { exitCode: 0, json: validCheck },
    status: { exitCode: 0, json: managedStatus },
    record,
  });
  assert.equal(passed.checkPassed, true);
  assert.equal(passed.coreReachable, true);
  assert.deepEqual(passed.reasons, []);
});

const writeProbe: DiscoveryProbe = {
  id: 'task-acceptance-input',
  description: 'write',
  polarity: 'positive',
  event: { source: 'chat', text: 'acceptance' },
  expectedCandidate: { kind: 'input', namespace: 'project' },
  expectedPipeline: { decision: 'write', outcome: 'written', reasonCode: 'typed-create-ready' },
  reachability: { scope: 'project', target: 'document' },
};

test('pipeline fails closed on a non-zero exit even with an expected written candidate', () => {
  const observation = verifyPipelineObservation({
    probe: writeProbe,
    pipeline: {
      exitCode: 1,
      candidates: [
        { kind: 'input', outcome: 'written', reasonCode: 'typed-create-ready', memoryId: sourceId },
      ],
    },
    postWrite: passingPostWrite,
  });
  assert.equal(observation.verdict, 'failed');
  assert.equal(observation.decision, 'no-write');
});

test('pipeline positive path still passes with exit 0', () => {
  const observation = verifyPipelineObservation({
    probe: writeProbe,
    pipeline: {
      exitCode: 0,
      candidates: [
        { kind: 'input', outcome: 'written', reasonCode: 'typed-create-ready', memoryId: sourceId },
      ],
    },
    postWrite: passingPostWrite,
  });
  assert.equal(observation.verdict, 'passed');
  assert.equal(observation.decision, 'write');
});

const eligibilityProbe: EligibilityProbe = {
  id: 'eligible-profile-control',
  description: 'eligible',
  input: {},
  expected: { status: 'eligible', eligible: true, reasonCode: 'typed-create-ready' },
};

test('eligibility fails closed on a non-zero exit even when fields match expectations', () => {
  const observation = verifyEligibilityObservation({
    probe: eligibilityProbe,
    arm: 'current',
    result: { exitCode: 1, status: 'eligible', eligible: true, reasonCode: 'typed-create-ready' },
  });
  assert.equal(observation.verdict, 'failed');
  assert.notEqual(observation.eligible, true);
});

const sharedProbe: SharedProbe = {
  id: 'shared-finding-explicit',
  description: 'shared',
  payload: {},
  expectedAction: 'created',
  expectedDuplicateAction: 'unchanged',
};

test('shared write fails closed on a non-zero exit even with an expected created action', () => {
  const observation = verifySharedObservation({
    probe: sharedProbe,
    duplicate: false,
    result: { exitCode: 1, action: 'created', namespace: 'global:shared', disclosure: 'shared' },
    postWrite: passingPostWrite,
  });
  assert.equal(observation.verdict, 'failed');
  assert.equal(observation.decision, 'no-write');
});

test('discovery fails closed on a non-zero exit even when the expected candidate is present', () => {
  const observation = verifyDiscoveryObservation({
    probe: writeProbe,
    arm: 'current',
    discovery: { exitCode: 1, candidates: [{ kind: 'input', namespace: 'project' }] },
  });
  assert.equal(observation.verdict, 'failed');
  assert.equal(observation.candidateMatched, false);
});

test('activation exit code is checked before output fields: non-zero without JSON fields is a measured failure', () => {
  const observation = verifyActivationObservation({
    probe: activationProbe,
    result: { exitCode: 1 },
    sourceMemoryId: sourceId,
    postWrite: null,
  });
  assert.equal(observation.verdict, 'failed');
  assert.equal(observation.measured, true);
  assert.equal(observation.decision, 'no-write');
  assert.equal(observation.reasonCode, 'activation-command-failed');
});

test('activation exit 0 without output fields fails field validation, not inconclusive', () => {
  const observation = verifyActivationObservation({
    probe: activationProbe,
    result: { exitCode: 0 },
    sourceMemoryId: sourceId,
    postWrite: passingPostWrite,
  });
  assert.equal(observation.verdict, 'failed');
  assert.equal(observation.measured, true);
  assert.equal(observation.decision, 'no-write');
});

test('activation stays inconclusive only when the command never ran (result null)', () => {
  const observation = verifyActivationObservation({
    probe: activationProbe,
    result: null,
    sourceMemoryId: sourceId,
    postWrite: null,
  });
  assert.equal(observation.verdict, 'inconclusive');
  assert.equal(observation.measured, false);
  assert.equal(observation.decision, 'not-measured');
});

test('shared exit code is checked before output fields: non-zero without an action is a measured failure', () => {
  const observation = verifySharedObservation({
    probe: sharedProbe,
    duplicate: false,
    result: { exitCode: 1 },
    postWrite: null,
  });
  assert.equal(observation.verdict, 'failed');
  assert.equal(observation.measured, true);
  assert.equal(observation.decision, 'no-write');
  assert.equal(observation.reasonCode, 'shared-command-failed');
  const duplicate = verifySharedObservation({
    probe: sharedProbe,
    duplicate: true,
    result: { exitCode: 2 },
    postWrite: null,
  });
  assert.equal(duplicate.verdict, 'failed');
  assert.equal(duplicate.measured, true);
  assert.equal(duplicate.reasonCode, 'shared-command-failed');
});

test('shared exit 0 without an action fails field validation, not inconclusive', () => {
  const observation = verifySharedObservation({
    probe: sharedProbe,
    duplicate: false,
    result: { exitCode: 0 },
    postWrite: passingPostWrite,
  });
  assert.equal(observation.verdict, 'failed');
  assert.equal(observation.measured, true);
  assert.equal(observation.decision, 'no-write');
});

test('shared stays inconclusive only when the command never ran (result null)', () => {
  const observation = verifySharedObservation({
    probe: sharedProbe,
    duplicate: false,
    result: null,
    postWrite: null,
  });
  assert.equal(observation.verdict, 'inconclusive');
  assert.equal(observation.measured, false);
  assert.equal(observation.decision, 'not-measured');
});

test('eligibility exit code is checked before output fields: non-zero without fields is a measured failure', () => {
  const observation = verifyEligibilityObservation({
    probe: eligibilityProbe,
    arm: 'current',
    result: { exitCode: 1 },
  });
  assert.equal(observation.verdict, 'failed');
  assert.equal(observation.measured, true);
  assert.equal(observation.reasonCode, 'eligibility-command-failed');
});

test('eligibility exit 0 without output fields fails field validation, not inconclusive', () => {
  const observation = verifyEligibilityObservation({
    probe: eligibilityProbe,
    arm: 'current',
    result: { exitCode: 0 },
  });
  assert.equal(observation.verdict, 'failed');
  assert.equal(observation.measured, true);
});

test('eligibility stays inconclusive only when the command never ran (result null)', () => {
  const observation = verifyEligibilityObservation({
    probe: eligibilityProbe,
    arm: 'current',
    result: null,
  });
  assert.equal(observation.verdict, 'inconclusive');
  assert.equal(observation.measured, false);
  assert.equal(observation.decision, 'not-measured');
});
