import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { test } from 'vitest';
import { elementAt } from '../../__tests__/helpers.js';
import { repositoryRoot } from '../../records/eval-fingerprint.js';
import {
  CAPABILITY_STATUSES,
  type CapabilityMatrix,
  capabilityMatrixIssues,
  loadCapabilityMatrixContext,
  readCapabilityMatrix,
  VERIFICATION_LAYERS,
} from '../capabilities.js';

const context = loadCapabilityMatrixContext();

function capability(matrix: CapabilityMatrix, id: string) {
  const found = matrix.capabilities.find((entry) => entry.capabilityId === id);
  assert.ok(found, `Expected capability ${id}`);
  return found;
}

function expectIssue(issues: string[], pattern: RegExp): void {
  assert.ok(
    issues.some((issue) => pattern.test(issue)),
    `Expected an issue matching ${pattern}, got:\n${issues.join('\n')}`,
  );
}

test('known-good: capability matrix loads with real references and honest coverage', () => {
  const matrix = readCapabilityMatrix();
  assert.equal(matrix.schemaVersion, 2);
  assert.deepEqual(
    matrix.capabilities.map((entry) => entry.capabilityId),
    [
      'installation-activation',
      'bootstrap-route-explain',
      'search-recall',
      'memory-typed-capture',
      'memory-lifecycle-curation',
      'profile-reconcile-recall',
      'task-acceptance-gate',
      'handoff-replay',
      'project-memory-boundary',
      'backup-restore-sync',
      'repository-map-writeback',
      'tools-inventory-selection',
      'audit-trail',
      'health-validate-doctor',
      'host-event-delivery',
      'authorization-precedence-boundary',
    ],
  );
  // No fabricated coverage: without attested host records or calibrated rubrics nothing may
  // claim covered-host / covered-semantic.
  for (const entry of matrix.capabilities) {
    assert.notEqual(entry.status, 'covered-host');
    assert.notEqual(entry.status, 'covered-semantic');
  }
  assert.equal(capability(matrix, 'host-event-delivery').status, 'unsupported');
  // Both gaps now have catalog-bound host scenarios, but no attested real-host record exists,
  // so they stay inconclusive instead of claiming coverage.
  assert.equal(capability(matrix, 'tools-inventory-selection').status, 'inconclusive');
  assert.equal(capability(matrix, 'authorization-precedence-boundary').status, 'inconclusive');
  for (const id of ['tools-inventory-selection', 'authorization-precedence-boundary']) {
    const entry = capability(matrix, id);
    assert.ok(entry.statusReason);
    assert.ok(entry.evidence.host.length > 0);
  }
  for (const id of ['backup-restore-sync', 'audit-trail']) {
    const entry = capability(matrix, id);
    assert.equal(entry.status, 'not-host-required');
    assert.ok(entry.statusReason);
    assert.ok(entry.evidence.deterministic.length > 0);
    assert.equal(entry.requiredLayers.includes('host'), false);
  }
  // Every host binding resolves against the live catalog and carries no fake run record.
  for (const entry of matrix.capabilities) {
    for (const ref of entry.evidence.host) {
      assert.ok(context.caseIds.has(ref.caseId), ref.caseId);
      assert.equal(ref.recordRef, undefined);
      assert.equal(ref.recordSha256, undefined);
    }
  }
});

test('known-good: capability data file satisfies the published schema', () => {
  const matrix = JSON.parse(
    readFileSync(
      join(repositoryRoot, 'packages/evaluation/catalog/coverage/capabilities.v2.json'),
      'utf8',
    ),
  );
  const schema = JSON.parse(
    readFileSync(
      join(repositoryRoot, 'packages/evaluation/catalog/coverage/capabilities.schema.json'),
      'utf8',
    ),
  );
  const validate = new Ajv2020({ allErrors: true, strict: true }).compile(schema);
  assert.equal(validate(matrix), true, JSON.stringify(validate.errors));
  // The published schema and the domain contract must not drift apart.
  assert.deepEqual(schema.$defs.status.enum, [...CAPABILITY_STATUSES]);
  assert.deepEqual(schema.$defs.layer.enum, [...VERIFICATION_LAYERS]);
});

test('known-bad: duplicate ids and schema violations fail closed', () => {
  const duplicate = structuredClone(readCapabilityMatrix());
  elementAt(duplicate.capabilities, 1).capabilityId = elementAt(
    duplicate.capabilities,
    0,
  ).capabilityId;
  expectIssue(capabilityMatrixIssues(duplicate, context), /ids must be unique/);

  const malformed = structuredClone(readCapabilityMatrix()) as unknown as Record<string, unknown>;
  delete malformed.schemaVersion;
  expectIssue(capabilityMatrixIssues(malformed, context), /violates schema/);
});

test('known-bad: unknown prompt rule, catalog case, command, and host references are rejected', () => {
  const unknownRule = structuredClone(readCapabilityMatrix());
  capability(unknownRule, 'memory-typed-capture').promptRuleIds.push('no-such-rule');
  expectIssue(capabilityMatrixIssues(unknownRule, context), /unknown prompt rule: no-such-rule/);

  const unknownCase = structuredClone(readCapabilityMatrix());
  capability(unknownCase, 'search-recall').evidence.host.push({ caseId: 'memory:no-such-case:0' });
  expectIssue(capabilityMatrixIssues(unknownCase, context), /unknown catalog case/);

  const legacyCommand = structuredClone(readCapabilityMatrix());
  capability(legacyCommand, 'memory-typed-capture').commands.push('krx memory capture-input');
  expectIssue(capabilityMatrixIssues(legacyCommand, context), /unregistered runtime command/);

  const unknownHost = structuredClone(readCapabilityMatrix());
  capability(unknownHost, 'installation-activation').policy.hosts.ids.push('not-a-host');
  expectIssue(capabilityMatrixIssues(unknownHost, context), /unknown host: not-a-host/);
});

test('known-bad: missing evidence paths and unpaired host records are rejected', () => {
  const missingPath = structuredClone(readCapabilityMatrix());
  capability(missingPath, 'task-acceptance-gate').evidence.deterministic.push(
    'packages/krx/src/__tests__/does-not-exist.test.ts',
  );
  expectIssue(capabilityMatrixIssues(missingPath, context), /missing deterministic evidence path/);

  const missingImplementation = structuredClone(readCapabilityMatrix());
  capability(missingImplementation, 'audit-trail').implementationPaths = [
    'scripts/no-such-file.ts',
  ];
  expectIssue(
    capabilityMatrixIssues(missingImplementation, context),
    /missing implementation path/,
  );

  const unpaired = structuredClone(readCapabilityMatrix());
  elementAt(capability(unpaired, 'installation-activation').evidence.host, 0).recordRef =
    'runs/record.json';
  expectIssue(capabilityMatrixIssues(unpaired, context), /must pair recordRef with recordSha256/);

  const missingRubric = structuredClone(readCapabilityMatrix());
  capability(missingRubric, 'authorization-precedence-boundary').evidence.semantic[0] = {
    kind: 'judge-rubric',
    ref: 'packages/evaluation/judges/rubrics/no-such-rubric.json',
    state: 'available',
  };
  expectIssue(capabilityMatrixIssues(missingRubric, context), /missing semantic evidence path/);
});

test('known-bad: coverage claims without the required evidence are rejected', () => {
  const coveredHost = structuredClone(readCapabilityMatrix());
  capability(coveredHost, 'installation-activation').status = 'covered-host';
  expectIssue(capabilityMatrixIssues(coveredHost, context), /requires an attested host run record/);

  const coveredDeterministic = structuredClone(readCapabilityMatrix());
  capability(coveredDeterministic, 'installation-activation').status = 'covered-deterministic';
  expectIssue(
    capabilityMatrixIssues(coveredDeterministic, context),
    /must not require host or semantic layers/,
  );

  const coveredSemantic = structuredClone(readCapabilityMatrix());
  capability(coveredSemantic, 'authorization-precedence-boundary').status = 'covered-semantic';
  expectIssue(
    capabilityMatrixIssues(coveredSemantic, context),
    /requires available semantic evidence/,
  );

  const layerGap = structuredClone(readCapabilityMatrix());
  const search = capability(layerGap, 'search-recall');
  search.status = 'covered-host';
  const searchHostRef = elementAt(search.evidence.host, 0);
  searchHostRef.recordRef = 'runs/record.json';
  searchHostRef.recordSha256 = 'a'.repeat(64);
  search.evidence.deterministic = [];
  expectIssue(capabilityMatrixIssues(layerGap, context), /required layer static has no evidence/);

  const notHostRequired = structuredClone(readCapabilityMatrix());
  delete capability(notHostRequired, 'backup-restore-sync').statusReason;
  expectIssue(capabilityMatrixIssues(notHostRequired, context), /requires a statusReason/);

  const notHostRequiredWithHost = structuredClone(readCapabilityMatrix());
  capability(notHostRequiredWithHost, 'backup-restore-sync').requiredLayers.push('host');
  expectIssue(
    capabilityMatrixIssues(notHostRequiredWithHost, context),
    /must not require the host layer/,
  );

  const missingReason = structuredClone(readCapabilityMatrix());
  delete capability(missingReason, 'tools-inventory-selection').statusReason;
  expectIssue(capabilityMatrixIssues(missingReason, context), /requires a statusReason/);

  const unsupportedEvidence = structuredClone(readCapabilityMatrix());
  capability(unsupportedEvidence, 'host-event-delivery').evidence.deterministic.push(
    'packages/krx/src/lib/audit/__tests__/audit.test.ts',
  );
  expectIssue(
    capabilityMatrixIssues(unsupportedEvidence, context),
    /must not claim commands or evidence/,
  );

  const blockingJudge = structuredClone(readCapabilityMatrix());
  capability(blockingJudge, 'authorization-precedence-boundary').policy.judge.mode =
    'release-blocking';
  expectIssue(
    capabilityMatrixIssues(blockingJudge, context),
    /release-blocking judge without available semantic evidence/,
  );
});
