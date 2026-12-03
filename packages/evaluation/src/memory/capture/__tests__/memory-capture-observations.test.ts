import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, test } from 'vitest';
import { type ArmContext, createArmContext, type PipelineResult } from '../memory-capture-arm.js';
import type { CliExecutor } from '../memory-capture-executor.js';
import {
  type CaptureProbeObservation,
  calculateCaptureArmMetrics,
  captureEffectivenessGate,
} from '../memory-capture-metrics.js';
import {
  activationObservations,
  pipelineObservations,
  sharedObservations,
} from '../memory-capture-observations.js';
import { loadCaptureProbes } from '../memory-capture-probes.js';
import { verifyDiscoveryObservation } from '../memory-capture-verifier.js';

const root = join(import.meta.dirname, '../../../../../..');
const corpus = loadCaptureProbes(root);

const validCheckJson = {
  version: 2,
  valid: true,
  checks: [{ id: 'core-reachability', status: 'passed' }],
};
const managedStatusJson = {
  storageState: 'managed',
  coreReachable: { reachable: 2, active: 2 },
  unindexedDocuments: 0,
  profileDimensions: 3,
  documentsByStatus: { active: 2, proposed: 3 },
};

const recordIds = new Map<string, string>([
  ['repo-test-constraint', `mem_${'1'.repeat(32)}`],
  ['task-acceptance-input', `mem_${'2'.repeat(32)}`],
  ['expensive-finding', `mem_${'3'.repeat(32)}`],
  ['reusable-experience', `mem_${'4'.repeat(32)}`],
]);
const sharedId = `mem_${'5'.repeat(32)}`;

function listDocument(memoryId: string, status: 'proposed' | 'active') {
  return {
    path: `content/project-prj_00000000-0000-0000-0000-000000000000/${memoryId}.md`,
    status,
  };
}

/** Pipeline results that exactly satisfy the frozen corpus expectations. */
function fabricatedPipelineResults(): Map<string, PipelineResult> {
  return new Map(
    corpus.discoveryProbes.map((probe) => {
      const expected = probe.expectedPipeline;
      const memoryId = recordIds.get(probe.id);
      const candidates =
        expected.outcome === undefined
          ? []
          : [
              {
                kind: probe.expectedCandidate?.kind ?? 'input',
                outcome: expected.outcome,
                reasonCode: expected.reasonCode ?? 'no-candidate',
                ...(memoryId === undefined ? {} : { memoryId }),
              },
            ];
      return [probe.id, { exitCode: 0, candidates }];
    }),
  );
}

interface ScriptedCommand {
  exitCode: number;
  json?: unknown;
  /** Raw stdout override: empty output, non-JSON text, etc. */
  stdout?: string;
}

/** Scripted CLI executor: real argv routing, configurable exit codes and JSON per command. */
function scriptedExecutor(options: {
  check?: ScriptedCommand;
  status?: ScriptedCommand;
  listDocuments?: Array<{ path: string; status: string }>;
  /** Index state after a successful activation: the activated record is now active. */
  listDocumentsAfterActivate?: Array<{ path: string; status: string }>;
  listExitCode?: number;
  activate?: ScriptedCommand;
  sharedWrite?: ScriptedCommand;
  sharedWriteFirst?: ScriptedCommand;
  sharedWriteSecond?: ScriptedCommand;
}): CliExecutor {
  const check = options.check ?? { exitCode: 0, json: validCheckJson };
  const status = options.status ?? { exitCode: 0, json: managedStatusJson };
  let sharedCalls = 0;
  let activated = false;
  return {
    kind: 'source-cli',
    run(argv) {
      const command = argv[1];
      let result: ScriptedCommand;
      if (command === 'check') result = check;
      else if (command === 'status') result = status;
      else if (command === 'list') {
        result = {
          exitCode: options.listExitCode ?? 0,
          json: {
            documents:
              (activated ? options.listDocumentsAfterActivate : undefined) ??
              options.listDocuments ??
              [],
          },
        };
      } else if (command === 'activate') {
        result = options.activate ?? {
          exitCode: 0,
          json: { status: 'active', memoryId: argv[3] },
        };
        if (result.exitCode === 0) activated = true;
      } else if (command === 'shared-write') {
        sharedCalls += 1;
        result = (sharedCalls === 1 ? options.sharedWriteFirst : options.sharedWriteSecond) ??
          options.sharedWrite ?? {
            exitCode: 0,
            json:
              sharedCalls === 1
                ? {
                    action: 'created',
                    namespace: 'global:shared',
                    disclosure: 'shared',
                    memoryId: sharedId,
                  }
                : { action: 'unchanged' },
          };
      } else {
        result = { exitCode: 0, json: {} };
      }
      return {
        exitCode: result.exitCode,
        stdout: result.stdout ?? JSON.stringify(result.json),
        stderr: '',
      };
    },
  };
}

function armWith(executor: CliExecutor): ArmContext {
  const workRoot = mkdtempSync(join(tmpdir(), 'kyrbis-capture-observations-'));
  onTestFinished(() => rmSync(workRoot, { recursive: true, force: true }));
  return createArmContext('current', executor, workRoot);
}

function pipelineDocuments(): Array<{ path: string; status: string }> {
  return [
    listDocument(recordIds.get('repo-test-constraint') as string, 'proposed'),
    listDocument(recordIds.get('expensive-finding') as string, 'proposed'),
    listDocument(recordIds.get('reusable-experience') as string, 'proposed'),
    listDocument(recordIds.get('task-acceptance-input') as string, 'active'),
  ];
}

test('pipeline post-write state fails closed when memory check exits non-zero with valid success JSON', () => {
  const current = armWith(
    scriptedExecutor({
      check: { exitCode: 1, json: validCheckJson },
      listDocuments: pipelineDocuments(),
    }),
  );
  const observations = pipelineObservations(current, corpus, fabricatedPipelineResults());
  for (const probeId of ['task-acceptance-input', 'repo-test-constraint', 'review-preference']) {
    const observation = observations.find((item) => item.probeId === probeId);
    assert.ok(observation, probeId);
    assert.equal(observation.verdict, 'failed', probeId);
    assert.equal(observation.checkPassed, false, probeId);
    assert.equal(observation.coreReachable, false, probeId);
  }
});

test('pipeline post-write state fails closed when memory status exits non-zero with managed JSON', () => {
  const current = armWith(
    scriptedExecutor({
      status: { exitCode: 1, json: managedStatusJson },
      listDocuments: pipelineDocuments(),
    }),
  );
  const observations = pipelineObservations(current, corpus, fabricatedPipelineResults());
  const observation = observations.find((item) => item.probeId === 'task-acceptance-input');
  assert.ok(observation);
  assert.equal(observation.verdict, 'failed');
  assert.equal(observation.coreReachable, false);
});

test('pipeline post-write state passes with exit 0 check/status and the exact captured records', () => {
  const current = armWith(scriptedExecutor({ listDocuments: pipelineDocuments() }));
  const observations = pipelineObservations(current, corpus, fabricatedPipelineResults());
  const positives = observations.filter((item) =>
    ['task-acceptance-input', 'repo-test-constraint', 'review-preference'].includes(item.probeId),
  );
  assert.equal(positives.length, 3);
  for (const observation of positives) {
    assert.equal(observation.verdict, 'passed', observation.probeId);
    assert.equal(observation.checkPassed, true, observation.probeId);
    assert.equal(observation.coreReachable, true, observation.probeId);
  }
});

test('pipeline exact-record binding still fails when the captured id is absent despite exit 0 everywhere', () => {
  const current = armWith(
    scriptedExecutor({
      // Interference: another active record keeps aggregate reachable===active.
      listDocuments: [listDocument(`mem_${'9'.repeat(32)}`, 'active')],
    }),
  );
  const observations = pipelineObservations(current, corpus, fabricatedPipelineResults());
  const observation = observations.find((item) => item.probeId === 'task-acceptance-input');
  assert.ok(observation);
  assert.equal(observation.verdict, 'failed');
  assert.equal(observation.coreReachable, false);
});

test('activation post-write state fails closed when memory check exits non-zero with valid success JSON', () => {
  const sourceId = recordIds.get('repo-test-constraint') as string;
  const current = armWith(
    scriptedExecutor({
      check: { exitCode: 1, json: validCheckJson },
      listDocuments: [listDocument(sourceId, 'active')],
    }),
  );
  const observations = activationObservations(current, corpus, fabricatedPipelineResults());
  assert.equal(observations.length, 1);
  const observation = observations[0];
  assert.ok(observation);
  assert.equal(observation.verdict, 'failed');
  assert.equal(observation.checkPassed, false);
  assert.equal(observation.coreReachable, false);
});

test('activation post-write state passes with exit 0 check/status and the exact activated record', () => {
  const sourceId = recordIds.get('repo-test-constraint') as string;
  const current = armWith(scriptedExecutor({ listDocuments: [listDocument(sourceId, 'active')] }));
  const observations = activationObservations(current, corpus, fabricatedPipelineResults());
  const observation = observations[0];
  assert.ok(observation);
  assert.equal(observation.verdict, 'passed');
  assert.equal(observation.decision, 'write');
  assert.equal(observation.checkPassed, true);
  assert.equal(observation.coreReachable, true);
});

test('activation post-write state fails closed when memory status exits non-zero', () => {
  const sourceId = recordIds.get('repo-test-constraint') as string;
  const current = armWith(
    scriptedExecutor({
      status: { exitCode: 1, json: managedStatusJson },
      listDocuments: [listDocument(sourceId, 'active')],
    }),
  );
  const observations = activationObservations(current, corpus, fabricatedPipelineResults());
  const observation = observations[0];
  assert.ok(observation);
  assert.equal(observation.verdict, 'failed');
  assert.equal(observation.coreReachable, false);
});

test('shared post-write state fails closed when memory check exits non-zero with valid success JSON', () => {
  const current = armWith(
    scriptedExecutor({
      check: { exitCode: 1, json: validCheckJson },
      listDocuments: [listDocument(sharedId, 'active')],
    }),
  );
  const observations = sharedObservations(current, corpus);
  assert.equal(observations.length, 2);
  const first = observations[0];
  assert.ok(first);
  assert.equal(first.verdict, 'failed');
  assert.equal(first.checkPassed, false);
  assert.equal(first.coreReachable, false);
});

test('shared post-write state passes with exit 0 check/status and the exact shared record', () => {
  const current = armWith(scriptedExecutor({ listDocuments: [listDocument(sharedId, 'active')] }));
  const observations = sharedObservations(current, corpus);
  const first = observations[0];
  const second = observations[1];
  assert.ok(first && second);
  assert.equal(first.verdict, 'passed');
  assert.equal(first.checkPassed, true);
  assert.equal(first.coreReachable, true);
  assert.equal(second.verdict, 'passed');
  assert.equal(second.decision, 'no-write');
});

test('shared post-write state fails closed when memory status exits non-zero', () => {
  const current = armWith(
    scriptedExecutor({
      status: { exitCode: 1, json: managedStatusJson },
      listDocuments: [listDocument(sharedId, 'active')],
    }),
  );
  const observations = sharedObservations(current, corpus);
  const first = observations[0];
  assert.ok(first);
  assert.equal(first.verdict, 'failed');
  assert.equal(first.coreReachable, false);
});

/** Executed commands with a non-zero exit and degraded output: empty, non-JSON, null and {}. */
const nonzeroDegradedOutputs: Array<{ name: string; command: ScriptedCommand }> = [
  { name: 'empty output', command: { exitCode: 1, stdout: '' } },
  { name: 'non-JSON output', command: { exitCode: 1, stdout: 'boom' } },
  { name: 'null JSON', command: { exitCode: 1, json: null } },
  { name: 'empty object', command: { exitCode: 1, json: {} } },
];

for (const { name, command } of nonzeroDegradedOutputs) {
  test(`activation non-zero with ${name} is a measured failure, never inconclusive`, () => {
    const sourceId = recordIds.get('repo-test-constraint') as string;
    const current = armWith(
      scriptedExecutor({ activate: command, listDocuments: [listDocument(sourceId, 'active')] }),
    );
    const observations = activationObservations(current, corpus, fabricatedPipelineResults());
    const observation = observations[0];
    assert.ok(observation);
    assert.equal(observation.verdict, 'failed', name);
    assert.equal(observation.measured, true, name);
    assert.equal(observation.decision, 'no-write', name);
    assert.equal(observation.reasonCode, 'activation-command-failed', name);
  });

  test(`shared first write non-zero with ${name} is a measured failure, never inconclusive`, () => {
    const current = armWith(
      scriptedExecutor({
        sharedWriteFirst: command,
        listDocuments: [listDocument(sharedId, 'active')],
      }),
    );
    const observations = sharedObservations(current, corpus);
    const first = observations[0];
    const second = observations[1];
    assert.ok(first && second);
    assert.equal(first.verdict, 'failed', name);
    assert.equal(first.measured, true, name);
    assert.equal(first.decision, 'no-write', name);
    assert.equal(first.reasonCode, 'shared-command-failed', name);
    // The idempotent repeat still ran successfully; it must not be blanket-failed.
    assert.equal(second.verdict, 'passed', name);
  });
}

test('activation exit 0 with an empty JSON object fails field validation, not inconclusive', () => {
  const sourceId = recordIds.get('repo-test-constraint') as string;
  const current = armWith(
    scriptedExecutor({
      activate: { exitCode: 0, json: {} },
      listDocuments: [listDocument(sourceId, 'active')],
    }),
  );
  const observations = activationObservations(current, corpus, fabricatedPipelineResults());
  const observation = observations[0];
  assert.ok(observation);
  assert.equal(observation.verdict, 'failed');
  assert.equal(observation.measured, true);
  assert.equal(observation.decision, 'no-write');
});

test('shared first write exit 0 with an empty JSON object fails field validation, not inconclusive', () => {
  const current = armWith(
    scriptedExecutor({
      sharedWriteFirst: { exitCode: 0, json: {} },
      listDocuments: [listDocument(sharedId, 'active')],
    }),
  );
  const observations = sharedObservations(current, corpus);
  const first = observations[0];
  assert.ok(first);
  assert.equal(first.verdict, 'failed');
  assert.equal(first.measured, true);
  assert.equal(first.decision, 'no-write');
});

test('shared duplicate write non-zero with empty output is a measured failure, never inconclusive', () => {
  const current = armWith(
    scriptedExecutor({
      sharedWriteSecond: { exitCode: 1, stdout: '' },
      listDocuments: [listDocument(sharedId, 'active')],
    }),
  );
  const observations = sharedObservations(current, corpus);
  const first = observations[0];
  const second = observations[1];
  assert.ok(first && second);
  assert.equal(first.verdict, 'passed');
  assert.equal(second.verdict, 'failed');
  assert.equal(second.measured, true);
  assert.equal(second.reasonCode, 'shared-command-failed');
});

/** Index state after activation: the repo constraint is active, the shared record exists. */
function activatedDocuments(): Array<{ path: string; status: string }> {
  return [
    listDocument(recordIds.get('repo-test-constraint') as string, 'active'),
    listDocument(recordIds.get('task-acceptance-input') as string, 'active'),
    listDocument(recordIds.get('expensive-finding') as string, 'proposed'),
    listDocument(recordIds.get('reusable-experience') as string, 'proposed'),
    listDocument(sharedId, 'active'),
  ];
}

/** Discovery observations that exactly satisfy the frozen corpus, via the real verifier. */
function fabricatedDiscoveryObservations(): CaptureProbeObservation[] {
  return corpus.discoveryProbes.map((probe) =>
    verifyDiscoveryObservation({
      probe,
      arm: 'current',
      discovery: {
        exitCode: 0,
        candidates: probe.expectedCandidate === null ? [] : [{ ...probe.expectedCandidate }],
      },
    }),
  );
}

/** Full current-arm observation set for gate composition, with real post-write orchestration. */
function gateObservations(current: ArmContext): CaptureProbeObservation[] {
  const pipelineResults = fabricatedPipelineResults();
  return [
    ...fabricatedDiscoveryObservations(),
    ...pipelineObservations(current, corpus, pipelineResults),
    ...activationObservations(current, corpus, pipelineResults),
    ...sharedObservations(current, corpus),
  ];
}

test('shared gate counterexample: first write non-zero with empty output blocks the gate even though the duplicate is unchanged and everything else passes', () => {
  const current = armWith(
    scriptedExecutor({
      listDocuments: pipelineDocuments(),
      listDocumentsAfterActivate: activatedDocuments(),
      sharedWriteFirst: { exitCode: 1, stdout: '' },
      sharedWriteSecond: { exitCode: 0, json: { action: 'unchanged' } },
    }),
  );
  const observations = gateObservations(current);
  const gate = captureEffectivenessGate(calculateCaptureArmMetrics(observations), observations);
  assert.equal(gate.gate, 'blocked', gate.reasons.join('; '));
  assert.ok(
    gate.reasons.some(
      (reason) => reason.includes('shared-finding-explicit') && reason.includes('non-zero'),
    ),
    gate.reasons.join('; '),
  );
  const shared = observations.filter((observation) => observation.stage === 'shared');
  assert.equal(shared[0]?.verdict, 'failed');
  assert.equal(shared[0]?.measured, true);
  // Not a blanket failure: the successful idempotent repeat stays passed.
  assert.equal(shared[1]?.verdict, 'passed');
});

test('shared gate positive control: healthy first write and unchanged duplicate keep the gate passed', () => {
  const current = armWith(
    scriptedExecutor({
      listDocuments: pipelineDocuments(),
      listDocumentsAfterActivate: activatedDocuments(),
    }),
  );
  const observations = gateObservations(current);
  const gate = captureEffectivenessGate(calculateCaptureArmMetrics(observations), observations);
  assert.equal(gate.gate, 'passed', gate.reasons.join('; '));
});

test('shared gate counterexample: first write non-zero, duplicate unchanged and stale check/status/list still blocks with the shared failure named', () => {
  const current = armWith(
    scriptedExecutor({
      check: { exitCode: 1, json: null },
      status: { exitCode: 1, json: null },
      listExitCode: 1,
      sharedWriteFirst: { exitCode: 1, json: null },
      sharedWriteSecond: { exitCode: 0, json: { action: 'unchanged' } },
    }),
  );
  const observations = gateObservations(current);
  const gate = captureEffectivenessGate(calculateCaptureArmMetrics(observations), observations);
  assert.equal(gate.gate, 'blocked');
  assert.ok(
    gate.reasons.some(
      (reason) => reason.includes('shared-finding-explicit') && reason.includes('non-zero'),
    ),
    gate.reasons.join('; '),
  );
  const shared = observations.filter((observation) => observation.stage === 'shared');
  assert.equal(shared[0]?.verdict, 'failed');
  assert.equal(shared[0]?.measured, true);
  assert.equal(shared[1]?.verdict, 'passed');
});
