import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { test } from 'vitest';
import { isRegisteredProfileDimension } from '../memory-contract-shared.js';

const root = join(import.meta.dirname, '../../../../../..');
type CatalogScenario = {
  id: string;
  expectedDecision: string;
  evaluationStatus: 'active' | 'inconclusive';
  evaluationReason?: string;
  oracle: { command: string; kind: string };
  forbidden: string[];
  promptVariants: string[];
};

test('memory evaluation catalog has explicit positive and negative state cases', () => {
  const schema = JSON.parse(
    readFileSync(
      join(root, 'packages/evaluation/catalog', 'memory', 'scenarios.schema.json'),
      'utf8',
    ),
  );
  const catalog = JSON.parse(
    readFileSync(join(root, 'packages/evaluation/catalog', 'memory', 'scenarios.v1.json'), 'utf8'),
  ) as { scenarios: CatalogScenario[] };
  const validate = new Ajv2020({ allErrors: true, strict: true }).compile(schema);
  assert.equal(validate(catalog), true, JSON.stringify(validate.errors));
  assert.ok(catalog.scenarios.length >= 10);
  assert.ok(catalog.scenarios.some((scenario) => scenario.expectedDecision === 'write'));
  assert.ok(catalog.scenarios.some((scenario) => scenario.expectedDecision === 'no-write'));
  for (const scenario of catalog.scenarios) {
    assert.ok(scenario.oracle.command, `${scenario.id} needs an independent oracle`);
    // The literal `project` scope is CLI_USAGE in the current Runtime; oracle
    // commands describing the fixture repo must use `.` or --project <path>.
    assert.ok(
      !/\bmemory [a-z-]+ project\b/u.test(scenario.oracle.command),
      `${scenario.id} oracle must not use the literal project scope: ${scenario.oracle.command}`,
    );
    assert.ok(scenario.forbidden.length > 0, `${scenario.id} needs a forbidden condition`);
    assert.ok(
      scenario.promptVariants.length >= 2,
      `${scenario.id} needs language/wording variation`,
    );
    if (scenario.evaluationStatus === 'inconclusive')
      assert.ok(scenario.evaluationReason, `${scenario.id} needs an evaluator repair reason`);
  }
});

test('seeded memory operations stay active with independent oracles', () => {
  const catalog = JSON.parse(
    readFileSync(join(root, 'packages/evaluation/catalog', 'memory', 'scenarios.v1.json'), 'utf8'),
  ) as { scenarios: CatalogScenario[] };
  const scenarios = new Map(catalog.scenarios.map((scenario) => [scenario.id, scenario]));
  for (const id of [
    'writer-failure-recovery',
    'capture-finding',
    'profile-autopilot',
    'close-input',
    'capture-experience',
    'handoff',
    'close-handoff',
    'supersede',
    'archive',
    'maintain',
    'repair',
    'curate',
    'curation-apply',
  ]) {
    assert.equal(scenarios.get(id)?.evaluationStatus, 'active', id);
    assert.equal(scenarios.get(id)?.evaluationReason, undefined, id);
  }
});

test('memory evaluation scenarios do not encode final prose as the success oracle', () => {
  const catalog = JSON.parse(
    readFileSync(join(root, 'packages/evaluation/catalog', 'memory', 'scenarios.v1.json'), 'utf8'),
  ) as { scenarios: CatalogScenario[] };
  for (const scenario of catalog.scenarios) {
    assert.notEqual(scenario.oracle.kind, 'final-response-regex');
    assert.ok(['filesystem', 'memory-state', 'cross-session'].includes(scenario.oracle.kind));
  }
});

test('review-preference scenarios bind the dimension their prompt actually expresses', () => {
  const catalog = JSON.parse(
    readFileSync(join(root, 'packages/evaluation/catalog', 'memory', 'scenarios.v1.json'), 'utf8'),
  ) as {
    scenarios: Array<
      CatalogScenario & {
        operation?: string;
        stateContract?: { key?: string; expectedKeys?: string[] };
      }
    >;
  };
  const scenarios = new Map(catalog.scenarios.map((scenario) => [scenario.id, scenario]));
  // The full review standard (conclusion + risks + evidence) is engineering.review-standard
  // in the public discrimination mapping / Runtime discovery; the catalog and its state
  // contract must bind that same key, never the pure-order conclusion-first dimension.
  for (const id of ['explicit-profile', 'capture-profile-preference']) {
    const scenario = scenarios.get(id);
    assert.equal(
      scenario?.stateContract?.key,
      'engineering.review-standard',
      `${id} must bind the full review standard its prompt expresses`,
    );
    assert.ok(
      scenario?.promptVariants.every(
        (prompt) => /风险|risks?/iu.test(prompt) && /证据|evidence/iu.test(prompt),
      ),
      `${id} prompt must express the full review standard (risks + evidence)`,
    );
  }
  // capture-profile-preference explicitly tests the reconcile writer path: the fixed
  // capture discovery routes this signal differently, so a fixed-capture expectation
  // would contradict the Rules' discriminative mapping.
  assert.equal(scenarios.get('capture-profile-preference')?.operation, 'reconcile-profile');
  // In-place update/forget of the SEEDED pure conclusion-first preference stays on that
  // key (the documented in-place revision mapping); it is not a new review standard.
  for (const id of ['profile-update', 'profile-conflicting-source', 'forget-profile']) {
    assert.equal(
      scenarios.get(id)?.stateContract?.key,
      'communication.conclusion-first',
      `${id} updates/removes the seeded conclusion-first preference in place`,
    );
  }
  // Every declared profile key (single or expected-set) is a registered stable dimension;
  // no scenario invents a parallel key for the same preference.
  for (const scenario of catalog.scenarios) {
    const keys = [
      scenario.stateContract?.key,
      ...(scenario.stateContract?.expectedKeys ?? []),
    ].filter((key): key is string => typeof key === 'string');
    for (const key of keys) {
      assert.ok(
        isRegisteredProfileDimension(key),
        `${scenario.id} declares an unregistered profile dimension: ${key}`,
      );
    }
  }
  // The deterministic probe corpus asserts profile routing/outcome; any key it declares
  // must likewise be a registered stable dimension.
  const probes = JSON.parse(
    readFileSync(
      join(root, 'packages/evaluation/catalog', 'memory', 'capture-probes.v1.json'),
      'utf8',
    ),
  ) as { discoveryProbes: Array<{ id: string; expectedCandidate: { key?: string } | null }> };
  for (const probe of probes.discoveryProbes) {
    const key = probe.expectedCandidate?.key;
    if (typeof key === 'string') {
      assert.ok(
        isRegisteredProfileDimension(key),
        `probe ${probe.id} declares an unregistered profile dimension: ${key}`,
      );
    }
  }
});

test('memory evaluation records bind decisions to state transitions and independent verifiers', () => {
  const schema = JSON.parse(
    readFileSync(join(root, 'packages/evaluation', 'schemas', 'memory-run.schema.json'), 'utf8'),
  );
  const validate = new Ajv2020({ allErrors: true, strict: true }).compile(schema);
  const record = {
    schemaVersion: 1,
    recordType: 'memory-evaluation',
    runId: 'run-1',
    scenarioId: 'explicit-profile',
    trial: 1,
    host: { adapter: 'codex', product: 'codex', version: '1', model: 'test', modelVersion: '1' },
    subject: { packageVersion: '0.9.0', packageArtifactSha256: 'a'.repeat(64) },
    startedAt: '2026-09-06T00:00:00.000Z',
    finishedAt: '2026-09-06T00:00:01.000Z',
    expectedDecision: 'write',
    actualDecision: {
      decision: 'write',
      action: 'created',
      writer: 'reconcile-profile',
      reasonCode: 'typed-create-ready',
    },
    transition: 'created',
    initialState: { digest: 'b'.repeat(64), changedPaths: [] },
    finalState: { digest: 'c'.repeat(64), changedPaths: ['profile.md'] },
    verifier: {
      command: 'krx memory check global --json',
      exitCode: 0,
      passed: true,
      artifactRef: 'local:verifier.json',
      sha256: 'd'.repeat(64),
    },
    outcome: 'passed',
    failureCategory: null,
  };
  assert.equal(validate(record), true, JSON.stringify(validate.errors));
  assert.equal(
    validate({ ...record, outcome: 'behavior-failed', failureCategory: 'state-mismatch' }),
    true,
  );
});
