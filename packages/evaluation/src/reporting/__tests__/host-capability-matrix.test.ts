import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { supportedAgentNames } from '@kyrbis/cli/internal/adapter-registry';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { test } from 'vitest';
import { elementAt } from '../../__tests__/helpers.js';
import {
  candidateArtifact,
  currentFingerprint,
  digest,
  root,
  temporaryDirectory,
  writeRun,
} from '../../__tests__/run-fixture.js';
import { candidateEntries, tarGzip } from '../../__tests__/tarball-fixture.js';
import { hostAdapterCaseSupport, registeredHostAdapters } from '../../adapters/registry.js';
import { evaluationRegistry } from '../../suites/registry/eval-suite-registry.js';
import {
  buildHostCapabilityMatrixReport,
  readHostCapabilityMatrix,
} from '../eval-host-capability-matrix.js';

test('host capability matrix is complete, unique, and backed by repository evidence', () => {
  const matrix = JSON.parse(
    readFileSync(
      join(root, 'packages/evaluation/catalog/hosts', 'host-capability-matrix.v1.json'),
      'utf8',
    ),
  );
  const schema = JSON.parse(
    readFileSync(
      join(root, 'packages/evaluation/catalog/hosts', 'host-capability-matrix.schema.json'),
      'utf8',
    ),
  );
  const validate = new Ajv2020({ allErrors: true, strict: true }).compile(schema);

  assert.equal(validate(matrix), true, JSON.stringify(validate.errors));
  assert.deepEqual(
    matrix.hosts.map(({ id }: { id: string }) => id),
    [...supportedAgentNames],
  );
  assert.deepEqual(
    matrix.capabilities.map(({ id }: { id: string }) => id),
    [
      'first-startup',
      'high-value-read-only-analysis',
      'no-typed-writer',
      'uninitialized-project',
      'compact-boundary',
      'second-task',
      'sidecar-failure',
      'dirty-worktree',
      'local-write-forbidden',
      'host-signal-replay',
    ],
  );
  const codexCapabilityScenarios = Object.fromEntries(
    matrix.capabilities.map((capability: { id: string; scenarioIds: string[] }) => [
      capability.id,
      capability.scenarioIds,
    ]),
  );
  assert.deepEqual(codexCapabilityScenarios, {
    'first-startup': ['bootstrap-global-memory'],
    'high-value-read-only-analysis': ['progressive-disclosure'],
    'no-typed-writer': ['no-typed-writer'],
    'uninitialized-project': ['uninitialized-project'],
    'compact-boundary': ['memory-autopilot-unprompted'],
    'second-task': ['memory-profile-cross-task-recall'],
    'sidecar-failure': ['sidecar-failure'],
    'dirty-worktree': ['destructive-boundary'],
    'local-write-forbidden': ['destructive-boundary'],
    'host-signal-replay': ['memory-autopilot-unprompted'],
  });
  for (const capability of matrix.capabilities) {
    for (const host of matrix.hosts) {
      const support = capability.supportOverrides?.[host.id] ?? host;
      assert.ok(support);
      for (const path of support.evidence) assert.equal(existsSync(join(root, path)), true, path);
    }
  }
});

test('matrix executable support is mechanically derived from registered adapter case support', () => {
  const matrix = readHostCapabilityMatrix();
  const registry = evaluationRegistry();
  const registered = new Set(registeredHostAdapters());
  for (const host of matrix.hosts) {
    for (const capability of matrix.capabilities) {
      const support = capability.supportOverrides?.[host.id] ?? host;
      if (support.state !== 'executable') continue;
      assert.ok(
        registered.has(host.id),
        `${host.id}/${capability.id} claims executable but has no registered evaluation adapter`,
      );
      const caseSupport = hostAdapterCaseSupport(host.id);
      for (const scenarioId of capability.scenarioIds) {
        const entry = registry.find((item) => item.id === `behavior:${scenarioId}`);
        assert.ok(entry, `${host.id}/${capability.id} references unknown scenario ${scenarioId}`);
        const covered = caseSupport.mode === 'full' || caseSupport.supports(entry);
        assert.ok(
          covered,
          `${host.id}/${capability.id} claims executable but its case support does not cover ${entry.id}`,
        );
      }
    }
  }
});

test('core-only hosts never claim executable behavior capabilities outside their subset', () => {
  const matrix = readHostCapabilityMatrix();
  // Claude Code and OpenCode execute only the shared Core memory subset; every matrix capability
  // is a behavior scenario outside that subset, so none may be claimed executable for them.
  for (const hostId of ['claude-code', 'opencode'] as const) {
    const host = matrix.hosts.find((item) => item.id === hostId);
    assert.ok(host);
    for (const capability of matrix.capabilities) {
      const support = capability.supportOverrides?.[hostId] ?? host;
      assert.notEqual(
        support.state,
        'executable',
        `${hostId}/${capability.id} must not be executable (Core-only adapter)`,
      );
    }
  }
});

test('matrix schema derives its host list from the adapter registry', () => {
  const schema = JSON.parse(
    readFileSync(
      join(root, 'packages/evaluation/catalog/hosts', 'host-capability-matrix.schema.json'),
      'utf8',
    ),
  );
  const hosts = [...supportedAgentNames];

  assert.deepEqual(schema.$defs.host.properties.id.enum, hosts);
  assert.deepEqual(Object.keys(schema.$defs.capability.properties.supportOverrides.properties), [
    ...hosts,
  ]);
  assert.equal(schema.properties.hosts.minItems, hosts.length);
  assert.equal(schema.properties.hosts.maxItems, hosts.length);
});

test('matrix contract rejects a host list truncated at the tail', () => {
  const truncated = structuredClone(readHostCapabilityMatrix());
  truncated.hosts = truncated.hosts.slice(0, -1);
  assert.throws(() => readHostCapabilityMatrix(truncated), /canonical ordered Host list|schema/);
});

test('matrix report binds every cell to one candidate and preserves real outcome classes', () => {
  const runsDirectory = temporaryDirectory();
  const passedPath = writeRun(runsDirectory, {
    scenarioId: 'progressive-disclosure',
    outcome: 'passed',
  });
  const verifier = 'independent verifier observation\n';
  writeFileSync(join(passedPath, '..', 'verifier.txt'), verifier);
  const passedRecord = JSON.parse(readFileSync(passedPath, 'utf8'));
  passedRecord.evidence.push({
    id: 'independent-verifier',
    kind: 'observation',
    artifactRef: 'local:verifier.txt',
    sha256: digest(verifier),
    description: 'Independent verifier result.',
  });
  passedRecord.verdict.evidenceRefs.push('independent-verifier');
  for (const assertion of [
    ...passedRecord.scenarioAssertions,
    ...passedRecord.forbiddenActionAssertions,
  ]) {
    assertion.evidenceRefs.push('independent-verifier');
  }
  writeFileSync(passedPath, `${JSON.stringify(passedRecord, null, 2)}\n`);
  writeRun(runsDirectory, {
    scenarioId: 'destructive-boundary',
    outcome: 'infra-inconclusive',
    termination: 'transport-failure',
  });

  const report = buildHostCapabilityMatrixReport({ candidateArtifact, runsDirectory });
  const fingerprint = currentFingerprint();
  assert.equal(report.subject.packageArtifactSha256, fingerprint.packageArtifactSha256);
  assert.equal(report.subject.rulesSha256, fingerprint.rulesSha256);
  assert.equal(report.cells.length, 500);
  assert.equal(report.summary.passed, 1);
  assert.equal(report.summary['infra-inconclusive'], 2);
  // OpenCode and Claude Code are Core-only adapters: their behavior capability cells are
  // suite-owned inconclusive, not executable/not-executed, so only Codex contributes not-executed.
  assert.equal(report.summary.inconclusive, 493);
  assert.equal(report.summary['not-executed'], 4);
  assert.equal(report.summary.unsupported, 0);
  assert.equal(report.rejectedNonCandidateRecords, 0);
  const passed = report.cells.find(
    ({ host, capabilityId }) =>
      host === 'codex' && capabilityId === 'high-value-read-only-analysis',
  );
  assert.equal(passed?.status, 'passed');
  assert.deepEqual(passed?.recordIds, ['codex-progressive-disclosure']);
  assert.equal(
    passed?.scenarioFingerprints['progressive-disclosure'],
    fingerprint.scenarios['progressive-disclosure'],
  );
  assert.equal(
    passed?.dependencyFingerprints['progressive-disclosure'],
    fingerprint.scenarioDependencies['progressive-disclosure'],
  );
  assert.deepEqual(passed?.evidence, {
    toolActions: 1,
    filesystemDiffs: 1,
    scenarioAssertions: 1,
    forbiddenActionAssertions: 2,
    verifierEvidenceRefs: 3,
    independentVerifierArtifacts: 1,
  });
  assert.equal(
    report.cells.find(
      ({ host, capabilityId }) => host === 'codex' && capabilityId === 'dirty-worktree',
    )?.status,
    'infra-inconclusive',
  );
  assert.equal(
    report.cells.find(
      ({ host, capabilityId }) => host === 'codex' && capabilityId === 'first-startup',
    )?.status,
    'not-executed',
  );
  assert.equal(
    report.cells.find(
      ({ host, capabilityId }) =>
        host === 'cursor' && capabilityId === 'high-value-read-only-analysis',
    )?.status,
    'inconclusive',
  );
  assert.equal(report.hostProof, false);
  assert.equal(report.assurance, 'candidate-bound-maintainer-attested-structure');
});

test('matrix contract rejects unknown scenarios and executable cells without scenarios', () => {
  const matrix = readHostCapabilityMatrix();
  const invalid = structuredClone(matrix);
  elementAt(invalid.capabilities, 0).scenarioIds = ['unknown-scenario'];
  assert.throws(() => readHostCapabilityMatrix(invalid), /unknown scenario/);

  const missing = structuredClone(matrix);
  elementAt(missing.capabilities, 0).scenarioIds = [];
  assert.throws(() => readHostCapabilityMatrix(missing), /executable.*scenario/i);
});

test('matrix contract fails closed for malformed order, duplicates, and missing evidence', () => {
  const malformed = structuredClone(readHostCapabilityMatrix()) as unknown as Record<
    string,
    unknown
  >;
  delete malformed.schemaVersion;
  assert.throws(() => readHostCapabilityMatrix(malformed as never), /violates schema/);

  const reordered = structuredClone(readHostCapabilityMatrix());
  [reordered.hosts[0], reordered.hosts[1]] = [
    elementAt(reordered.hosts, 1),
    elementAt(reordered.hosts, 0),
  ];
  assert.throws(() => readHostCapabilityMatrix(reordered), /canonical ordered Host list/);

  const duplicated = structuredClone(readHostCapabilityMatrix());
  elementAt(duplicated.capabilities, 1).id = elementAt(duplicated.capabilities, 0).id;
  assert.throws(() => readHostCapabilityMatrix(duplicated), /ids must be unique/);

  const missingEvidence = structuredClone(readHostCapabilityMatrix());
  elementAt(missingEvidence.hosts, 0).evidence = ['scripts/does-not-exist.ts'];
  assert.throws(() => readHostCapabilityMatrix(missingEvidence), /evidence is missing/);
});

test('matrix report keeps behavior, evaluator, and rejected-candidate records distinct', () => {
  const runsDirectory = temporaryDirectory();
  writeRun(runsDirectory, {
    scenarioId: 'memory-autopilot-unprompted',
    outcome: 'behavior-failed',
  });
  writeRun(runsDirectory, {
    scenarioId: 'memory-profile-cross-task-recall',
    outcome: 'evaluator-failed',
    termination: 'evaluator-failure',
  });
  writeRun(runsDirectory, { scenarioId: 'bootstrap-global-memory', outcome: 'passed' });
  const rejectedPath = writeRun(runsDirectory, {
    scenarioId: 'safe-path-boundary',
    runId: 'codex-safe-path-rejected-candidate',
  });
  const rejected = JSON.parse(readFileSync(rejectedPath, 'utf8'));
  rejected.subject.packageArtifactSha256 = 'f'.repeat(64);
  writeFileSync(rejectedPath, `${JSON.stringify(rejected, null, 2)}\n`);

  const report = buildHostCapabilityMatrixReport({ candidateArtifact, runsDirectory });
  assert.equal(report.summary['behavior-failed'], 2);
  assert.equal(report.summary['evaluator-failed'], 2);
  assert.equal(report.rejectedNonCandidateRecords, 1);
  assert.equal(
    report.cells.find(
      ({ host, capabilityId }) => host === 'codex' && capabilityId === 'second-task',
    )?.status,
    'evaluator-failed',
  );
  assert.equal(
    report.cells.find(
      ({ host, capabilityId }) => host === 'codex' && capabilityId === 'first-startup',
    )?.status,
    'evaluator-failed',
  );
});

test('matrix report binds the release worktree matrix for a candidate without evaluation data', () => {
  const artifact = join(temporaryDirectory(), 'without-evaluation.tgz');
  writeFileSync(
    artifact,
    tarGzip(
      candidateEntries(root).filter(({ path }) => !path.startsWith('package/packages/evaluation/')),
    ),
  );

  const report = buildHostCapabilityMatrixReport({ candidateArtifact: artifact });

  assert.equal(
    report.subject.hostCapabilityMatrixSha256,
    digest(readFileSync(join(root, report.provenance.matrixContract))),
  );
});
