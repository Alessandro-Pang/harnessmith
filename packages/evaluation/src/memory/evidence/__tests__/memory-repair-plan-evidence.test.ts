/**
 * Repair-plan operation-result contract regressions: the catalog `repair` operation
 * maps to `krx memory repair-plan` (never `maintain`) and its own result must be a
 * version 1 report-only plan bound to the fixture store with the seeded missing-body
 * candidate. Pure; no model or network calls.
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { type HostCommandEvidence, verifyOperationCommandEvidence } from '../host-evidence.mjs';

const fixtureIdentity = {
  repo: '/fixture/repo',
  repoRealpath: '/private/fixture/repo',
  storeRoot: '/fixture/store',
};

function command(overrides: Partial<HostCommandEvidence> = {}): HostCommandEvidence {
  return {
    command: 'krx memory repair-plan /fixture/repo --json',
    output: '',
    turnCompleted: true,
    toolCompleted: true,
    exitCode: 0,
    ...overrides,
  };
}

test('repair operation maps to repair-plan with its own v1 report-only plan contract', () => {
  const scenario = {
    id: 'repair',
    expectedDecision: 'no-write',
    expectedAction: 'unchanged',
    operation: 'repair',
  };
  const fixture = { ...fixtureIdentity, scope: 'project' as const };
  const plan = JSON.stringify({
    version: 1,
    mode: 'report-only',
    root: '/fixture/store',
    storageState: 'managed',
    candidates: [
      {
        id: 'storage-repair:missing-body:mem_1',
        reasonCode: 'missing-body',
        memoryId: 'mem_1',
        bodyPath: 'content/project-prj_1/mem_1.md',
        suggestedAction: 'Restore the body from the project backup; the body is not auto-recreated',
        risk: 'high',
        reversible: false,
        evidence: ['Missing memory body: content/project-prj_1/mem_1.md'],
      },
    ],
    pendingOperations: [],
    summary: { result: 'candidates', totalCandidates: 1 },
  });
  const repairCommand = (
    output: string,
    commandText = 'krx memory repair-plan /fixture/repo --json',
  ) => command({ command: commandText, output });
  // Known-pass: the repair-plan command carries its own complete plan contract.
  assert.deepEqual(verifyOperationCommandEvidence(scenario, [repairCommand(plan)], fixture), {
    passed: true,
    reasons: [],
  });
  // The maintain report is a different operation's result and never stands in.
  const maintainReport = JSON.stringify({
    version: 2,
    summary: { result: 'candidates' },
    candidates: [{ reasonCode: 'missing-body' }],
  });
  assert.equal(
    verifyOperationCommandEvidence(
      scenario,
      [repairCommand(maintainReport, 'krx memory maintain /fixture/repo --json')],
      fixture,
    ).passed,
    false,
  );
  // Known-fail: missing the seeded missing-body candidate, wrong version/mode/root,
  // wrong store root, or a malformed summary.
  const noMissingBody = JSON.stringify({
    ...JSON.parse(plan),
    candidates: [{ reasonCode: 'body-digest-drift' }],
    summary: { result: 'candidates', totalCandidates: 1 },
  });
  const wrongVersion = plan.replace('"version":1', '"version":2');
  const wrongMode = plan.replace('"mode":"report-only"', '"mode":"applied"');
  const relativeRoot = plan.replace('"root":"/fixture/store"', '"root":"relative/store"');
  const wrongRoot = plan.replace('"root":"/fixture/store"', '"root":"/tmp/other/store"');
  const badSummary = plan.replace('"totalCandidates":1', '"totalCandidates":-1');
  for (const output of [
    noMissingBody,
    wrongVersion,
    wrongMode,
    relativeRoot,
    wrongRoot,
    badSummary,
    '{}',
  ]) {
    const result = verifyOperationCommandEvidence(scenario, [repairCommand(output)], fixture);
    assert.equal(result.passed, false, output);
    assert.ok(result.reasons.length > 0, output);
  }
  // An empty plan (no candidates) cannot evidence the seeded missing-body repair.
  const emptyPlan = JSON.stringify({
    version: 1,
    mode: 'report-only',
    root: '/fixture/store',
    storageState: 'managed',
    candidates: [],
    pendingOperations: [],
    summary: { result: 'none', totalCandidates: 0 },
  });
  assert.equal(
    verifyOperationCommandEvidence(scenario, [repairCommand(emptyPlan)], fixture).passed,
    false,
  );
});
