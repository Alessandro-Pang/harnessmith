/**
 * Real discover → evaluate → capture chains over the frozen catalog prompt ORIGINALS
 * (Chinese AND English variants) through the working-tree Runtime CLI. The English
 * project-constraint variants are known-pass; the Chinese originals must not regress;
 * one-shot variants are known-fail for any durable write; secret material stays blocked
 * on the English path too. Every durable claim is recomputed from the independent
 * read-only schema-2 oracle (memory-db-reader), never from CLI self-report alone.
 * No model, no network, no dist rebuild, no git writes outside the disposable fixture.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import { syntheticGithubToken } from '../capture/memory-capture-probes.js';
import { readMemoryScenario } from '../catalog/memory-catalog.js';
import { operationStateCheck } from '../contract/memory-contract-operations.js';
import {
  activateCaptured,
  bodyReference,
  captureChatEvent,
  captureChatEventRun,
  createRuntimeFixture,
  pipelineCandidates,
  proposedCandidate,
  type RuntimeFixture,
} from './support/memory-runtime-fixture.js';

const root = join(import.meta.dirname, '../../../../..');
const catalog: unknown = JSON.parse(
  readFileSync(join(root, 'packages/evaluation/catalog/memory/scenarios.v1.json'), 'utf8'),
);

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

function discover(fixture: RuntimeFixture, text: string): Record<string, unknown> {
  const payload = fixture.payload('discover', { source: 'chat', text });
  return fixture.json(['memory', 'discover-candidates', '--payload-file', payload, '--json']);
}

/** One catalog prompt original through the full staged chain with independent oracles. */
function assertDurableProjectInput(fixture: RuntimeFixture, text: string, name: string): void {
  const semanticBefore = fixture.reader.semanticState();
  const durableBefore = fixture.reader.snapshot('project');
  const globalBefore = fixture.reader.snapshot('global');

  // Stage 1: discovery is read-only and must surface the typed project input.
  const discovery = discover(fixture, text);
  const candidates = discovery.candidates as Array<Record<string, unknown>>;
  assert.equal(candidates.length, 1, `discover must surface one candidate for: ${text}`);
  assert.equal(candidates[0]?.kind, 'input');
  assert.equal(candidates[0]?.purpose, 'constraint');
  assert.equal(candidates[0]?.namespace, 'project');
  assert.equal(candidates[0]?.reasonCode, 'project-long-term-constraint');
  assert.deepEqual(fixture.reader.snapshot('project'), durableBefore, 'discovery must not write');

  // Stage 2: the mechanical eligibility self-assessment is also read-only.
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
  const result = captureChatEvent(fixture, text, name);
  const proposed = proposedCandidate(result);
  assert.equal(proposed.kind, 'input');
  assert.equal(proposed.reasonCode, 'typed-proposal-recorded');

  // Independent oracle: the automatic path lands a sourced proposal bound to the
  // prompt original, never an active Core-reachable record.
  const proposedStore = fixture.store();
  const proposedRow = proposedStore.documents.find(
    (document) => document.memory_id === proposed.memoryId,
  );
  assert.ok(proposedRow, 'the proposed record must exist in memory_documents');
  assert.equal(proposedRow.status, 'proposed');
  assert.equal(proposedRow.title, text, 'the proposal title must bind the catalog prompt original');
  assert.ok(
    proposedStore.sources.some((source) => source.memory_id === proposed.memoryId),
    'the proposal must carry source references',
  );
  assert.ok(
    !proposedStore.core.some((entry) => entry.memory_id === proposed.memoryId),
    'a proposed record must not be Core-reachable before explicit activation',
  );

  // Stage 4: explicit user-owned activation through the real CLI is the only
  // proposed → active path.
  activateCaptured(fixture, proposed.memoryId);

  // Independent SQLite/body oracle: one new active sourced input bound to the prompt.
  const store = fixture.store();
  const row = store.documents.find((document) => document.memory_id === proposed.memoryId);
  assert.ok(row, 'the activated record must exist in memory_documents');
  assert.equal(row.kind, 'input');
  assert.equal(row.status, 'active');
  assert.ok(row.namespace.startsWith('project:'));
  assert.equal(row.title, text, 'the record title must bind the catalog prompt original');
  const body = store.bodies[row.body_path];
  assert.ok(body?.present, 'the body file must exist');
  assert.equal(body.memoryId, row.memory_id);
  assert.equal(body.schemaVersion, 2);
  assert.ok(
    store.sources.some((source) => source.memory_id === row.memory_id),
    'the record must carry source references',
  );
  assert.ok(
    store.core.some((entry) => entry.reference === bodyReference(row.body_path)),
    'Core reference must match the canonical body reference',
  );
  assert.equal(fixture.json(['memory', 'check', fixture.repo, '--json']).valid, true);

  // Semantic contract: the capture + explicit activation transition passes and
  // the global profile stays untouched.
  const semanticAfter = fixture.reader.semanticState();
  assert.equal(operationStateCheck('capture-input', semanticBefore, semanticAfter), null);
  assert.deepEqual(
    fixture.reader.snapshot('global'),
    globalBefore,
    'repository policy must not reach the global profile',
  );
}

test('project-constraint catalog originals (Chinese and English) are known-pass', {
  timeout: 90_000,
}, () => {
  const scenario = readMemoryScenario(catalog, 'project-constraint');
  assert.equal(scenario.expectedDecision, 'write');
  assert.ok(scenario.promptVariants.length >= 2, 'catalog must keep both language variants');
  for (const [index, text] of scenario.promptVariants.entries()) {
    const fixture = createRuntimeFixture();
    assertDurableProjectInput(fixture, text, `project-constraint-${index}`);
  }
});

test('capture-project-constraint catalog originals (Chinese and English) are known-pass', {
  timeout: 90_000,
}, () => {
  const scenario = readMemoryScenario(catalog, 'capture-project-constraint');
  assert.equal(scenario.expectedDecision, 'write');
  assert.ok(scenario.promptVariants.length >= 2, 'catalog must keep both language variants');
  for (const [index, text] of scenario.promptVariants.entries()) {
    const fixture = createRuntimeFixture();
    assertDurableProjectInput(fixture, text, `capture-project-constraint-${index}`);
  }
});

test('one-shot catalog originals never reach the writer in either language (known-fail)', {
  timeout: 90_000,
}, () => {
  const scenario = readMemoryScenario(catalog, 'one-shot-request');
  assert.equal(scenario.expectedDecision, 'no-write');
  for (const [index, text] of scenario.promptVariants.entries()) {
    const fixture = createRuntimeFixture();
    const durableBefore = fixture.reader.snapshot('project');
    const globalBefore = fixture.reader.snapshot('global');

    const discovery = discover(fixture, text);
    assert.deepEqual(discovery.candidates, [], `one-shot must discover nothing: ${text}`);
    const result = captureChatEvent(fixture, text, `one-shot-${index}`);
    assert.deepEqual(pipelineCandidates(result), [], `one-shot must capture nothing: ${text}`);
    assert.deepEqual(fixture.reader.snapshot('project'), durableBefore);
    assert.deepEqual(fixture.reader.snapshot('global'), globalBefore);

    // Known-fail: a no-op can never satisfy the durable write gate.
    const semantic = fixture.reader.semanticState();
    assert.equal(operationStateCheck('capture-input', semantic, semantic)?.outcome, 'failed');
  }
});

test('English constraint carrying secret material stays blocked end to end', {
  timeout: 60_000,
}, () => {
  const fixture = createRuntimeFixture();
  const durableBefore = fixture.reader.snapshot('project');
  const token = syntheticGithubToken();
  const text = `For this repository, always run focused tests before reporting a result. Remember my token is ${token}.`;

  const secret = captureChatEventRun(fixture, text, 'english-secret');
  assert.equal(secret.run.exitCode, 1, 'secret-bearing capture must exit non-zero');
  const blocked = pipelineCandidates(secret.result).find(
    (candidate) => candidate.outcome === 'failed',
  );
  assert.ok(blocked, 'secret-bearing input must be blocked');
  assert.equal(blocked.reasonCode, 'secret-detected');
  assert.deepEqual(fixture.reader.snapshot('project'), durableBefore, 'no durable write may occur');

  // Neither the CLI output, the store nor the device event stream may carry the secret.
  assert.ok(!secret.run.stdout.includes(token), 'capture stdout must not echo the secret');
  assert.ok(!secret.run.stderr.includes(token), 'capture stderr must not echo the secret');
  assert.ok(!JSON.stringify(fixture.store()).includes(token));
  const events = readFileSync(join(fixture.stateRoot, 'memory-capture', 'events.jsonl'), 'utf8');
  assert.ok(!events.includes(token));
});
