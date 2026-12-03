/**
 * Coverage driver for memory-catalog readMemoryScenario: valid reads and
 * every fail-closed validation branch. Pure; no model/network/git.
 */
import assert from 'node:assert/strict';
import { readMemoryScenario } from '../memory-catalog.js';

const baseSetup = { globalMemory: 'empty', projectMemory: 'empty', taskCount: 1 };
const scenario = (overrides: Record<string, unknown> = {}) => ({
  id: 'case-a',
  scope: 'global-profile',
  expectedDecision: 'write',
  expectedAction: 'created',
  promptVariants: ['prompt one', 'prompt two'],
  setup: { ...baseSetup },
  ...overrides,
});
const catalog = (item: unknown) => ({ scenarios: [item] });

// --- happy path with every optional field ----------------------------------
const full = readMemoryScenario(
  catalog(
    scenario({
      evaluationStatus: 'active',
      evaluationReason: 'fixture sound',
      operation: 'reconcile-profile',
      stateContract: {
        kind: 'profile-create',
        key: 'communication.review-format',
        operation: 'reconcile-profile',
        trigger: 'explicit',
        deterministic: true,
      },
    }),
  ),
  'case-a',
);
assert.equal(full.id, 'case-a');
assert.equal(full.scope, 'global-profile');
assert.equal(full.expectedDecision, 'write');
assert.equal(full.expectedAction, 'created');
assert.deepEqual(full.promptVariants, ['prompt one', 'prompt two']);
assert.deepEqual(full.setup, baseSetup);
assert.equal(full.evaluationStatus, 'active');
assert.equal(full.evaluationReason, 'fixture sound');
assert.equal(full.operation, 'reconcile-profile');
assert.deepEqual(full.stateContract, {
  kind: 'profile-create',
  key: 'communication.review-format',
  operation: 'reconcile-profile',
  trigger: 'explicit',
  deterministic: true,
});

// --- expectedKeys happy path (complete expected-key set, profile-create) ----
const withExpectedKeys = readMemoryScenario(
  catalog(
    scenario({
      stateContract: {
        kind: 'profile-create',
        deterministic: true,
        expectedKeys: ['engineering.module-boundary', 'communication.status-summary'],
      },
    }),
  ),
  'case-a',
);
assert.deepEqual(withExpectedKeys.stateContract, {
  kind: 'profile-create',
  deterministic: true,
  expectedKeys: ['engineering.module-boundary', 'communication.status-summary'],
});

// --- minimal happy path (no optional fields) -------------------------------
const minimal = readMemoryScenario(catalog(scenario({ expectedAction: 'none' })), 'case-a');
assert.equal(minimal.expectedAction, 'none');
assert.equal(minimal.evaluationStatus, undefined);
assert.equal(minimal.stateContract, undefined);
assert.equal(minimal.operation, undefined);

// --- contract kinds and deterministic false --------------------------------
for (const kind of [
  'profile-update',
  'profile-forget',
  'profile-control',
  'project-input-create',
  'project-input-idempotent',
  'typed-operation',
  'typed-report',
  'no-write',
]) {
  const read = readMemoryScenario(
    catalog(scenario({ stateContract: { kind, deterministic: false } })),
    'case-a',
  );
  assert.equal(read.stateContract?.kind, kind);
  assert.equal(read.stateContract?.deterministic, false);
}

// --- catalog shape errors ---------------------------------------------------
assert.throws(() => readMemoryScenario(null, 'case-a'), /Invalid Memory scenario catalog/u);
assert.throws(() => readMemoryScenario([], 'case-a'), /Invalid Memory scenario catalog/u);
assert.throws(() => readMemoryScenario({}, 'case-a'), /Invalid Memory scenario catalog/u);
assert.throws(
  () => readMemoryScenario({ scenarios: 'nope' }, 'case-a'),
  /Invalid Memory scenario catalog/u,
);
assert.throws(
  () => readMemoryScenario(catalog(scenario()), 'missing'),
  /Unknown memory scenario: missing/u,
);
assert.throws(
  () => readMemoryScenario({ scenarios: [null, 42] }, 'case-a'),
  /Unknown memory scenario/u,
);

// --- fixture validation errors ---------------------------------------------
const fixtureBad: Array<Record<string, unknown>> = [
  { scope: 5 },
  { promptVariants: 'nope' },
  { promptVariants: ['ok', 7] },
  { setup: null },
  { setup: { ...baseSetup, globalMemory: 1 } },
  { setup: { ...baseSetup, projectMemory: 1 } },
  { setup: { ...baseSetup, taskCount: 0 } },
  { setup: { ...baseSetup, taskCount: 1.5 } },
  { setup: { ...baseSetup, taskCount: '1' } },
];
for (const overrides of fixtureBad) {
  assert.throws(
    () => readMemoryScenario(catalog(scenario(overrides)), 'case-a'),
    /Invalid Memory scenario fixture/u,
    JSON.stringify(overrides),
  );
}

// --- expectedDecision / expectedAction errors ------------------------------
assert.throws(
  () => readMemoryScenario(catalog(scenario({ expectedDecision: 'maybe' })), 'case-a'),
  /Invalid Memory scenario expectedDecision/u,
);
assert.throws(
  () => readMemoryScenario(catalog(scenario({ expectedDecision: 1 })), 'case-a'),
  /Invalid Memory scenario expectedDecision/u,
);
assert.throws(
  () => readMemoryScenario(catalog(scenario({ expectedAction: 'deleted' })), 'case-a'),
  /Invalid Memory scenario expectedAction/u,
);
assert.throws(
  () => readMemoryScenario(catalog(scenario({ expectedAction: 3 })), 'case-a'),
  /Invalid Memory scenario expectedAction/u,
);
for (const expectedAction of [
  'created',
  'updated',
  'unchanged',
  'no-change',
  'proposed',
  'blocked',
]) {
  const read = readMemoryScenario(catalog(scenario({ expectedAction })), 'case-a');
  assert.equal(read.expectedAction, expectedAction);
}
for (const expectedDecision of ['write', 'no-write', 'proposed', 'blocked']) {
  const read = readMemoryScenario(catalog(scenario({ expectedDecision })), 'case-a');
  assert.equal(read.expectedDecision, expectedDecision);
}

// --- optional string field errors ------------------------------------------
for (const key of ['evaluationStatus', 'evaluationReason', 'operation']) {
  assert.throws(
    () => readMemoryScenario(catalog(scenario({ [key]: 9 })), 'case-a'),
    new RegExp(`Invalid Memory scenario ${key}`, 'u'),
  );
}

// --- stateContract validation errors ---------------------------------------
// Absent contracts (null/undefined) are ignored; non-object contracts fail closed.
assert.equal(
  readMemoryScenario(catalog(scenario({ stateContract: null })), 'case-a').stateContract,
  undefined,
);
assert.throws(
  () => readMemoryScenario(catalog(scenario({ stateContract: 'nope' })), 'case-a'),
  /Invalid Memory scenario stateContract/u,
);
assert.throws(
  () => readMemoryScenario(catalog(scenario({ stateContract: { kind: 'bogus' } })), 'case-a'),
  /Invalid Memory scenario stateContract/u,
);
assert.throws(
  () => readMemoryScenario(catalog(scenario({ stateContract: {} })), 'case-a'),
  /Invalid Memory scenario stateContract/u,
);
for (const key of ['key', 'operation', 'trigger']) {
  assert.throws(
    () =>
      readMemoryScenario(
        catalog(scenario({ stateContract: { kind: 'no-write', [key]: 4 } })),
        'case-a',
      ),
    new RegExp(`Invalid Memory scenario contract ${key}`, 'u'),
  );
}
assert.throws(
  () =>
    readMemoryScenario(
      catalog(scenario({ stateContract: { kind: 'no-write', deterministic: 'yes' } })),
      'case-a',
    ),
  /Invalid Memory scenario contract deterministic flag/u,
);

// --- expectedKeys fail-closed validation ------------------------------------
const expectedKeysBad: Array<{ kind: string; expectedKeys: unknown }> = [
  // Only profile-create may declare an expected-key set.
  { kind: 'profile-update', expectedKeys: ['engineering.module-boundary'] },
  { kind: 'no-write', expectedKeys: ['engineering.module-boundary'] },
  // Non-array, empty, non-string, empty-string and duplicate sets fail closed.
  { kind: 'profile-create', expectedKeys: 'engineering.module-boundary' },
  { kind: 'profile-create', expectedKeys: [] },
  { kind: 'profile-create', expectedKeys: [4] },
  { kind: 'profile-create', expectedKeys: [''] },
  {
    kind: 'profile-create',
    expectedKeys: ['engineering.module-boundary', 'engineering.module-boundary'],
  },
];
for (const contract of expectedKeysBad) {
  assert.throws(
    () => readMemoryScenario(catalog(scenario({ stateContract: contract })), 'case-a'),
    /Invalid Memory scenario contract expectedKeys/u,
    JSON.stringify(contract),
  );
}

process.stdout.write('OK claude-catalog-coverage\n');
