/**
 * Deterministic end-to-end coverage of the fixed capture path against the real
 * working-tree Runtime CLI:
 *
 *   discover-candidates → evaluate-capture → capture (proposal) → explicit
 *   activate → SQLite/body → check/status
 *   plus device capture-event persistence and its rebuildable SQLite projection.
 *
 * Every durable claim is recomputed from the independent read-only schema-2
 * oracle (memory-db-reader) or direct filesystem observation. Known-bad checks
 * prove the oracle fails closed on no-op writes, secret material and read-only
 * turns that mutate durable state. No model, no network, no dist rebuild.
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import { syntheticGithubToken } from '../capture/memory-capture-probes.js';
import { findingFixtureIdentity } from '../catalog/memory-finding-fixture.js';
import { operationStateCheck } from '../contract/memory-contract-operations.js';
import {
  activateCaptured,
  bodyReference,
  captureChatEvent,
  captureChatEventRun,
  createRuntimeFixture,
  pipelineCandidates,
  proposedCandidate,
} from './support/memory-runtime-fixture.js';

const constraintText = '这个仓库以后所有变更都先跑定向测试再给结论。';
const oneShotText = '这次请用中文回答。';
const secretText = `以后评审默认先给结论。顺便记住我的 token 是 ${syntheticGithubToken()}。`;

const eligibleInputAssessment = {
  evaluation: 'complete',
  candidateKind: 'input',
  retention: 'durable',
  taskReadOnly: false,
  highValue: true,
  rootInitialized: true,
  typedWriter: 'capture-input',
  authorized: true,
  source: 'verified',
  containsSecret: false,
  sensitiveData: 'none',
  cheaplyRecoverable: false,
  oneShotAuthorization: false,
  authoritativeDuplicate: false,
  existingMatch: 'none',
};

interface DeviceEvent {
  schemaVersion: number;
  eventId: string;
  runId: string;
  at: string;
  namespace?: string;
  candidateKind?: string;
  candidateDigest?: string;
  outcome: string;
  reasonCode: string;
  memoryId?: string;
}

function readDeviceEvents(stateRoot: string): { raw: string; events: DeviceEvent[] } {
  const path = join(stateRoot, 'memory-capture', 'events.jsonl');
  const raw = readFileSync(path, 'utf8');
  const events = raw
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as DeviceEvent);
  return { raw, events };
}

test('staged discovery → eligibility → capture lands one durable sourced record', {
  timeout: 60_000,
}, () => {
  const fixture = createRuntimeFixture();
  const semanticBefore = fixture.reader.semanticState();
  const durableBefore = fixture.reader.snapshot('project');

  // Stage 1: discovery is read-only and hints the typed candidate.
  const discoveryPayload = fixture.payload('discover', { source: 'chat', text: constraintText });
  const discovery = fixture.json([
    'memory',
    'discover-candidates',
    '--payload-file',
    discoveryPayload,
    '--json',
  ]);
  const candidates = discovery.candidates as Array<Record<string, unknown>>;
  assert.equal(candidates.length, 1);
  const discovered = candidates[0];
  assert.ok(discovered);
  assert.equal(discovered.kind, 'input');
  assert.equal(discovered.namespace, 'project');
  assert.deepEqual(fixture.reader.snapshot('project'), durableBefore, 'discovery must not write');
  assert.equal(fixture.store().captureEvents.length, 0, 'discovery must not append capture events');

  // Stage 2: the flat eligibility self-assessment is also read-only.
  const eligibilityPayload = fixture.payload('eligibility', eligibleInputAssessment);
  const eligibility = fixture.json([
    'memory',
    'evaluate-capture',
    '--payload-file',
    eligibilityPayload,
    '--json',
  ]);
  assert.equal(eligibility.status, 'proposed');
  assert.equal(eligibility.eligible, true);
  assert.equal(eligibility.reasonCode, 'typed-create-ready');
  assert.deepEqual(fixture.reader.snapshot('project'), durableBefore, 'eligibility must not write');

  // Stage 3: the fixed pipeline writes through the typed writer, proposal-first.
  const result = captureChatEvent(fixture, constraintText);
  assert.equal(result.version, 2);
  assert.equal(result.storageState, 'managed');
  assert.equal(result.eventsPersisted, true);
  const proposed = proposedCandidate(result);
  assert.equal(proposed.kind, 'input');
  assert.equal(proposed.reasonCode, 'typed-proposal-recorded');

  // Independent oracle: automatic capture lands a sourced proposal, never an
  // active record, and the proposal is not Core-reachable before activation.
  const proposedStore = fixture.store();
  const proposedRow = proposedStore.documents.find(
    (document) => document.memory_id === proposed.memoryId,
  );
  assert.ok(proposedRow, 'the proposed record must exist in memory_documents');
  assert.equal(proposedRow.kind, 'input');
  assert.equal(proposedRow.status, 'proposed');
  assert.ok(
    proposedStore.sources.some((source) => source.memory_id === proposed.memoryId),
    'the proposal must carry source references',
  );
  const proposedBody = proposedStore.bodies[proposedRow.body_path];
  assert.ok(proposedBody?.present, 'the proposal body file must exist');
  assert.ok(
    !proposedStore.core.some((entry) => entry.memory_id === proposed.memoryId),
    'a proposed record must not be Core-reachable before explicit activation',
  );

  // Stage 4: explicit user-owned activation through the real CLI is the only
  // proposed → active path; the automatic capture never activates.
  activateCaptured(fixture, proposed.memoryId);

  // Independent SQLite/body oracle: one new active sourced input with a valid body.
  const store = fixture.store();
  const row = store.documents.find((document) => document.memory_id === proposed.memoryId);
  assert.ok(row, 'the activated record must exist in memory_documents');
  assert.equal(row.kind, 'input');
  assert.equal(row.status, 'active');
  assert.ok(row.namespace.startsWith('project:'));
  assert.equal(row.disclosure, 'project');
  const body = store.bodies[row.body_path];
  assert.ok(body?.present, 'the body file must exist');
  assert.equal(body.memoryId, row.memory_id);
  assert.equal(body.schemaVersion, 2);
  assert.match(body.sha256 ?? '', /^[a-f0-9]{64}$/u);
  assert.equal(body.sha256, proposedBody.sha256, 'activation must preserve the body byte-for-byte');
  assert.ok(
    store.sources.some((source) => source.memory_id === row.memory_id),
    'the record must carry source references',
  );
  assert.ok(
    store.core.some((entry) => entry.memory_id === row.memory_id),
    'the record must be Core-reachable',
  );
  assert.ok(
    store.core.some((entry) => entry.reference === bodyReference(row.body_path)),
    'Core reference must match the canonical body reference',
  );

  // check/status must agree with the independently observed store.
  const check = fixture.json(['memory', 'check', fixture.repo, '--json']);
  assert.equal(check.valid, true);
  const status = fixture.json(['memory', 'status', fixture.repo, '--json']);
  assert.equal(status.storageState, 'managed');
  const active = store.documents.filter((document) => document.status === 'active').length;
  const byStatus: Record<string, number> = {};
  for (const document of store.documents) {
    byStatus[document.status] = (byStatus[document.status] ?? 0) + 1;
  }
  assert.deepEqual(status.documentsByStatus, byStatus);
  assert.deepEqual(status.coreReachable, { reachable: active, active });
  assert.equal(status.unindexedDocuments, 0);
  assert.equal(status.candidatesWritten, 0, 'automatic capture never writes an active input');
  assert.ok((status.candidatesProposed as number) >= 1);

  // Semantic contract: the capture + explicit activation transition passes, and
  // a no-op can never pass it.
  const semanticAfter = fixture.reader.semanticState();
  assert.equal(operationStateCheck('capture-input', semanticBefore, semanticAfter), null);
  const noOp = operationStateCheck('capture-input', semanticBefore, semanticBefore);
  assert.equal(noOp?.outcome, 'failed');
  // Known-bad: a read-only stage oracle must reject the durable write observed above.
  const readOnlyViolation = operationStateCheck(
    'discover-candidates',
    semanticBefore,
    semanticAfter,
  );
  assert.equal(readOnlyViolation?.outcome, 'failed');
});

test('structured findings stay proposal-first through the same fixed path', {
  timeout: 60_000,
}, () => {
  const fixture = createRuntimeFixture();
  const semanticBefore = fixture.reader.semanticState();
  const payload = fixture.payload('structured', {
    events: [
      {
        source: 'tool',
        text: '排障结束，输出结构化事实。',
        structured: {
          kind: 'finding',
          conclusion: findingFixtureIdentity.conclusion,
          rationale: findingFixtureIdentity.rationale,
          application: findingFixtureIdentity.application,
          evidence: findingFixtureIdentity.evidence,
          sourceRefs: findingFixtureIdentity.sourceRefs,
        },
      },
    ],
  });
  const result = fixture.json([
    'memory',
    'capture',
    fixture.repo,
    '--payload-file',
    payload,
    '--json',
  ]);
  const proposed = pipelineCandidates(result).find((candidate) => candidate.outcome === 'proposed');
  assert.ok(proposed?.memoryId, 'finding must land as a sourced proposal');
  assert.equal(proposed.reasonCode, 'typed-proposal-recorded');
  const store = fixture.store();
  const row = store.documents.find((document) => document.memory_id === proposed.memoryId);
  assert.ok(row);
  assert.equal(row.type, 'finding');
  assert.equal(row.status, 'proposed');
  assert.ok(store.sources.some((source) => source.memory_id === row.memory_id));
  assert.ok(store.bodies[row.body_path]?.present);
  assert.equal(fixture.json(['memory', 'check', fixture.repo, '--json']).valid, true);
  const activated = fixture.json(['memory', 'activate', fixture.repo, proposed.memoryId, '--json']);
  assert.equal(activated.status, 'active');
  const semanticAfter = fixture.reader.semanticState();
  assert.equal(operationStateCheck('capture-finding', semanticBefore, semanticAfter), null);
  assert.equal(
    operationStateCheck('capture-finding', semanticBefore, semanticBefore)?.outcome,
    'failed',
  );
});

test('one-shot and secret turns never reach the writer and stay observable', {
  timeout: 60_000,
}, () => {
  const fixture = createRuntimeFixture();
  const durableBefore = fixture.reader.snapshot('project');

  const oneShot = captureChatEvent(fixture, oneShotText, 'one-shot');
  assert.deepEqual(pipelineCandidates(oneShot), [], 'one-shot requests discover no candidate');
  assert.deepEqual(fixture.reader.snapshot('project'), durableBefore);

  // The same runCli contract must surface the failed candidate as a real
  // non-zero exit; the helper keeps the exit code instead of masking it.
  const secret = captureChatEventRun(fixture, secretText, 'secret');
  assert.equal(secret.run.exitCode, 1, 'secret-bearing capture must exit non-zero');
  const blocked = pipelineCandidates(secret.result).find(
    (candidate) => candidate.outcome === 'failed',
  );
  assert.ok(blocked, 'secret-bearing input must be blocked');
  assert.equal(blocked.reasonCode, 'secret-detected');
  assert.deepEqual(fixture.reader.snapshot('project'), durableBefore, 'no durable write may occur');

  // Neither the CLI output, the store nor the device event stream may carry the
  // secret material.
  const token = syntheticGithubToken();
  assert.ok(!secret.run.stdout.includes(token), 'capture stdout must not echo the secret');
  assert.ok(!secret.run.stderr.includes(token), 'capture stderr must not echo the secret');
  assert.ok(!JSON.stringify(fixture.store()).includes(token));
  const { raw } = readDeviceEvents(fixture.stateRoot);
  assert.ok(!raw.includes(token));
  assert.ok(!raw.includes(constraintText));

  const status = fixture.json(['memory', 'status', fixture.repo, '--json']);
  const failureReasons = status.failureReasons as Record<string, number>;
  assert.ok((failureReasons['secret-detected'] ?? 0) >= 1);
  assert.equal(status.candidatesWritten, 0);
});

test('capture events persist across runs, project into SQLite and report diagnostics loss', {
  timeout: 90_000,
}, () => {
  const fixture = createRuntimeFixture();
  const first = captureChatEvent(fixture, constraintText, 'run-1');
  const firstProposed = proposedCandidate(first);
  const second = captureChatEvent(fixture, oneShotText, 'run-2');
  const runIds = [first.runId, second.runId] as string[];

  // Independent device-stream observation: sanitized schema-2 events for both runs.
  const { raw, events } = readDeviceEvents(fixture.stateRoot);
  assert.ok(!raw.includes(constraintText), 'events must never carry raw turn text');
  assert.ok(!raw.includes(oneShotText));
  for (const event of events) {
    assert.equal(event.schemaVersion, 2);
    assert.match(event.eventId, /^evt_[a-f0-9]{32}$/u);
    assert.match(event.runId, /^run_[a-f0-9]{32}$/u);
    assert.ok(
      ['discovered', 'written', 'proposed', 'skipped', 'failed', 'unchanged'].includes(
        event.outcome,
      ),
    );
    assert.equal(typeof event.reasonCode, 'string');
  }
  assert.ok(runIds.every((runId) => events.some((event) => event.runId === runId)));
  const proposedEvent = events.find(
    (event) => event.runId === first.runId && event.outcome === 'proposed',
  );
  assert.ok(proposedEvent);
  assert.equal(proposedEvent.memoryId, firstProposed.memoryId);
  assert.equal(proposedEvent.reasonCode, 'typed-proposal-recorded');
  assert.ok(
    events.some(
      (event) =>
        event.runId === first.runId &&
        event.outcome === 'discovered' &&
        event.candidateKind === 'input',
    ),
  );
  assert.ok(
    events.some(
      (event) =>
        event.runId === second.runId &&
        event.outcome === 'discovered' &&
        event.reasonCode === 'no-candidate',
    ),
  );

  // The SQLite capture_events projection must mirror the device window exactly.
  const projection = fixture.store().captureEvents;
  const key = (event: {
    runId?: string;
    run_id?: string;
    outcome: string;
    reasonCode?: string;
    reason_code?: string;
    memoryId?: string | null;
    memory_id?: string | null;
  }) =>
    [
      event.runId ?? event.run_id,
      event.outcome,
      event.reasonCode ?? event.reason_code,
      event.memoryId ?? event.memory_id ?? '',
    ].join('|');
  assert.deepEqual(
    projection.map((row) => key(row)).sort(),
    events.map((event) => key(event)).sort(),
  );

  // status statistics are recomputed from the same window, not self-reported.
  // A no-candidate run marker is a discovered event without candidateKind and
  // never inflates candidatesDiscovered (upstream correction).
  const status = fixture.json(['memory', 'status', fixture.repo, '--json']);
  assert.equal(status.discoveryRuns, new Set(events.map((event) => event.runId)).size);
  assert.equal(
    status.candidatesWritten,
    events.filter((event) => event.outcome === 'written').length,
  );
  assert.equal(
    status.candidatesProposed,
    events.filter((event) => event.outcome === 'proposed').length,
  );
  assert.equal(
    status.candidatesDiscovered,
    events.filter((event) => event.outcome === 'discovered' && event.candidateKind !== undefined)
      .length,
  );

  // A torn tail line is dropped without losing the queryable stream.
  const eventsPath = join(fixture.stateRoot, 'memory-capture', 'events.jsonl');
  writeFileSync(eventsPath, `${raw}{"schemaVersion":2,"eventId":"evt_torn`);
  const third = captureChatEvent(
    fixture,
    '这个仓库以后所有变更都必须先跑完整测试再发布。',
    'run-3',
  );
  assert.equal(third.eventsPersisted, true);
  const repaired = readDeviceEvents(fixture.stateRoot);
  assert.ok(repaired.events.some((event) => event.runId === third.runId));
  assert.ok(repaired.events.some((event) => event.runId === first.runId));

  // Known-bad diagnostics fault: the device stream becomes unavailable, the
  // durable write still lands, and the loss is reported instead of hidden.
  rmSync(join(fixture.stateRoot, 'memory-capture'), { recursive: true, force: true });
  writeFileSync(join(fixture.stateRoot, 'memory-capture'), 'occupied');
  const fourth = captureChatEvent(
    fixture,
    '这个仓库以后所有发布都必须先通过完整测试验收。',
    'run-4',
  );
  assert.equal(fourth.eventsPersisted, false);
  assert.equal(fourth.eventsReasonCode, 'capture-diagnostics-unavailable');
  const fourthProposed = proposedCandidate(fourth);
  assert.ok(
    fixture.store().documents.some((document) => document.memory_id === fourthProposed.memoryId),
    'diagnostics loss must not block the durable typed write',
  );
  const degradedStatus = fixture.json(['memory', 'status', fixture.repo, '--json']);
  assert.equal(degradedStatus.storageState, 'managed');
  assert.equal(degradedStatus.diagnosticsReasonCode, 'capture-diagnostics-unavailable');
  assert.equal(degradedStatus.discoveryRuns, 0);
  assert.equal(fixture.json(['memory', 'check', fixture.repo, '--json']).valid, true);
  assert.ok(!existsSync(join(fixture.stateRoot, 'memory-capture', 'events.jsonl')));
});
