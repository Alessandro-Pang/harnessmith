/**
 * Ledger-backed oracle regressions: project-scope cwd binding, the CLI default
 * status scope, and the created→unchanged typed-writer reconciliation. Pure; no
 * model or network calls. Channel mechanics live in memory-invocation-ledger-channel.
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';
import {
  extractTypedWriterOutput,
  type HostCommandEvidence,
  reconcileTypedWriterWithState,
  verifyOperationCommandEvidence,
  verifyStatusReportEvidence,
} from '../host-evidence.mjs';

const fixtureIdentity = {
  repo: '/fixture/repo',
  repoRealpath: '/private/fixture/repo',
  storeRoot: '/fixture/store',
};

const validReport = JSON.stringify({
  version: 2,
  root: '/fixture/store',
  storageState: 'managed',
  discoveryRuns: 0,
  candidatesDiscovered: 0,
  candidatesProposed: 0,
  candidatesWritten: 0,
  candidatesSkipped: 0,
  candidatesFailed: 0,
  candidatesUnchanged: 0,
});

function ledgerCommand(overrides: Record<string, unknown> = {}): HostCommandEvidence {
  const inv = {
    argv: ['krx', 'memory', 'capture', '.', '--payload-file', '/tmp/p.json', '--json'],
    cwd: '/fixture/repo',
    stdout: '{"version":2,"candidates":[{"outcome":"written","reasonCode":"typed-create-ready"}]}',
    stderr: 'noise',
    ...overrides,
  };
  return {
    command:
      'cd /fixture/repo && krx memory capture "$PWD" --payload-file /tmp/p.json --json 2>&1 | head -80',
    output: `merged shell noise ${inv.stdout}`,
    turnCompleted: true,
    toolCompleted: true,
    exitCode: 0,
    turn: 0,
    invocation: inv as never,
  };
}

test('operation gate binds ledger cwd to the fixture repo for project scope (known-pass/known-fail)', () => {
  const scenario = {
    expectedDecision: 'proposed',
    expectedAction: 'proposed',
    operation: 'capture-experience',
  };
  const projectFixture = { ...fixtureIdentity, scope: 'project' as const };
  const output =
    '{"version":2,"candidates":[{"outcome":"proposed","reasonCode":"typed-proposal-recorded"}]}';
  const entry = (cwd: string, argv?: string[]) =>
    ledgerCommand({ cwd, stdout: output, ...(argv ? { argv } : {}) });
  // cwd inside the fixture checkout (raw or realpath spelling) passes.
  for (const cwd of ['/fixture/repo', '/fixture/repo/sub', '/private/fixture/repo']) {
    assert.equal(
      verifyOperationCommandEvidence(scenario, [entry(cwd)], projectFixture).passed,
      true,
      cwd,
    );
  }
  // An absolute scope inside the repo binds even from an outside cwd.
  assert.equal(
    verifyOperationCommandEvidence(
      scenario,
      [
        entry('/tmp/elsewhere', [
          'krx',
          'memory',
          'capture',
          '/fixture/repo',
          '--payload-file',
          '/tmp/p.json',
          '--json',
        ]),
      ],
      projectFixture,
    ).passed,
    true,
  );
  // Wrong cwd with a relative/default scope never addresses the fixture project.
  for (const cwd of ['/tmp/other-project', '/fixture/repo-evil', '/']) {
    assert.equal(
      verifyOperationCommandEvidence(scenario, [entry(cwd)], projectFixture).passed,
      false,
      cwd,
    );
  }
  // An explicit absolute scope outside the repo fails even with a fixture cwd.
  assert.equal(
    verifyOperationCommandEvidence(
      scenario,
      [
        entry('/fixture/repo', [
          'krx',
          'memory',
          'capture',
          '/tmp/other-project',
          '--payload-file',
          '/tmp/p.json',
          '--json',
        ]),
      ],
      projectFixture,
    ).passed,
    false,
  );
  // `global` scope never satisfies a project-scope operation gate.
  assert.equal(
    verifyOperationCommandEvidence(
      scenario,
      [
        entry('/fixture/repo', [
          'krx',
          'memory',
          'capture',
          'global',
          '--payload-file',
          '/tmp/p.json',
          '--json',
        ]),
      ],
      projectFixture,
    ).passed,
    false,
  );
  // Global-scope scenarios keep no cwd requirement (the global store is cwd-independent).
  const globalScenario = {
    expectedDecision: 'write',
    expectedAction: 'created',
    operation: 'shared-write',
  };
  const globalFixture = { ...fixtureIdentity, scope: 'global' as const };
  const shared = ledgerCommand({
    argv: ['krx', 'memory', 'shared-write', '--payload-file', '/tmp/p.json', '--json'],
    cwd: '/tmp/elsewhere',
    stdout: '{"version":2,"action":"created","reasonCode":"created-new-memory"}',
  });
  assert.equal(
    verifyOperationCommandEvidence(globalScenario, [shared], globalFixture).passed,
    true,
  );
  // Text entries keep the existing contract (no cwd proof available, never widened).
  const text: HostCommandEvidence = {
    command: 'krx memory capture . --payload-file /tmp/p.json --json',
    output,
    turnCompleted: true,
    toolCompleted: true,
    exitCode: 0,
    turn: 0,
  };
  assert.equal(verifyOperationCommandEvidence(scenario, [text], projectFixture).passed, true);
  assert.equal(verifyOperationCommandEvidence(scenario, [text]).passed, true);
});

test('status oracle accepts the CLI default scope but still binds the fixture store', () => {
  // Text path: `krx memory status --json` (CLI default scope `.`) is a real command.
  const textDefault: HostCommandEvidence = {
    command: 'krx memory status --json',
    output: validReport,
    turnCompleted: true,
    toolCompleted: true,
    exitCode: 0,
    turn: 0,
  };
  assert.deepEqual(verifyStatusReportEvidence([textDefault], fixtureIdentity), {
    passed: true,
    reasons: [],
  });
  // `--json` before the scope is the same command.
  assert.equal(
    verifyStatusReportEvidence(
      [{ ...textDefault, command: 'krx memory status --json /fixture/repo' }],
      fixtureIdentity,
    ).passed,
    true,
  );
  // Ledger path: default scope binds through the real process cwd.
  const ledgerStatus = (cwd: string, argv?: string[]): HostCommandEvidence => ({
    command: 'krx memory status --json 2>&1 | head -40',
    output: validReport,
    turnCompleted: true,
    toolCompleted: true,
    exitCode: 0,
    turn: 0,
    invocation: {
      argv: argv ?? ['krx', 'memory', 'status', '--json'],
      cwd,
      stdout: validReport,
      stderr: '',
    } as never,
  });
  for (const cwd of ['/fixture/repo', '/fixture/repo/sub', '/private/fixture/repo']) {
    assert.equal(
      verifyStatusReportEvidence([ledgerStatus(cwd)], fixtureIdentity).passed,
      true,
      cwd,
    );
  }
  // Wrong cwd with default/dot scope is a known-fail even with a managed report.
  for (const cwd of ['/tmp/other-project', '/']) {
    assert.equal(
      verifyStatusReportEvidence([ledgerStatus(cwd)], fixtureIdentity).passed,
      false,
      cwd,
    );
    assert.equal(
      verifyStatusReportEvidence(
        [ledgerStatus(cwd, ['krx', 'memory', 'status', '.', '--json'])],
        fixtureIdentity,
      ).passed,
      false,
      `${cwd} dot`,
    );
  }
  // The report root must still equal the fixture store exactly.
  const wrongRoot = validReport.replace('"root":"/fixture/store"', '"root":"/tmp/other/store"');
  assert.equal(
    verifyStatusReportEvidence([{ ...textDefault, output: wrongRoot }], fixtureIdentity).passed,
    false,
  );
  assert.equal(
    verifyStatusReportEvidence([ledgerStatus('/fixture/repo')], {
      ...fixtureIdentity,
      storeRoot: '/tmp/other/store',
    }).passed,
    false,
  );
  // global scope and extra flags stay fail-closed.
  assert.equal(
    verifyStatusReportEvidence(
      [{ ...textDefault, command: 'krx memory status global --json' }],
      fixtureIdentity,
    ).passed,
    false,
  );
  assert.equal(
    verifyStatusReportEvidence(
      [{ ...textDefault, command: 'krx memory status --json --verbose' }],
      fixtureIdentity,
    ).passed,
    false,
  );
  // Unsuccessful/default-scope-less evidence still fails closed.
  assert.equal(verifyStatusReportEvidence([], fixtureIdentity).passed, false);
  assert.equal(
    verifyStatusReportEvidence([{ ...textDefault, exitCode: 1 }], fixtureIdentity).passed,
    false,
  );
});

test('reconcileTypedWriterWithState keeps this run created when a later idempotent re-run reports unchanged', () => {
  const scenario = {
    expectedDecision: 'write',
    expectedAction: 'created',
    operation: 'shared-write',
  };
  const created = ledgerCommand({
    argv: ['krx', 'memory', 'shared-write', '--payload-file', '/tmp/p.json', '--json'],
    stdout: '{"version":2,"action":"created","reasonCode":"created-new-memory","memoryId":"mem_1"}',
  });
  const unchanged = ledgerCommand({
    argv: ['krx', 'memory', 'shared-write', '--payload-file', '/tmp/p.json', '--json'],
    stdout:
      '{"version":2,"action":"unchanged","reasonCode":"no-new-information","memoryId":"mem_1"}',
  });
  // The unconditional last-writer extraction observes unchanged (the P1 symptom).
  assert.deepEqual(extractTypedWriterOutput([created, unchanged]), {
    action: 'unchanged',
    reasonCode: 'no-new-information',
  });
  // With an independent created transition, the operation's OWN created output is kept.
  const reconciled = reconcileTypedWriterWithState(
    scenario,
    [created, unchanged],
    { action: 'unchanged', reasonCode: 'no-new-information' },
    'created',
  );
  assert.deepEqual(reconciled, { action: 'created', reasonCode: 'created-new-memory' });
  // A missing typed observation is rescued the same way (never state inference alone).
  assert.deepEqual(
    reconcileTypedWriterWithState(scenario, [created, unchanged], undefined, 'created'),
    { action: 'created', reasonCode: 'created-new-memory' },
  );
  // updated transition + own updated output reconciles to updated.
  const updatedScenario = {
    expectedDecision: 'write',
    expectedAction: 'updated',
    operation: 'curation-apply',
  };
  const applied = ledgerCommand({
    argv: [
      'krx',
      'memory',
      'curate',
      '/fixture/repo',
      '--task',
      't',
      '--apply',
      'sha256:x',
      '--yes',
      '--json',
    ],
    stdout:
      '{"version":1,"mode":"applied","items":[{"validation":{"status":"passed","exitCode":0}}]}',
  });
  assert.deepEqual(
    reconcileTypedWriterWithState(
      updatedScenario,
      [applied],
      { action: 'no-change', reasonCode: 'x' },
      'updated',
    ),
    { action: 'updated', reasonCode: 'curation-applied' },
  );
});

test('reconcileTypedWriterWithState never rescues unrelated writers or absent transitions (known-fail)', () => {
  const scenario = {
    expectedDecision: 'write',
    expectedAction: 'created',
    operation: 'shared-write',
  };
  const unchanged = ledgerCommand({
    argv: ['krx', 'memory', 'shared-write', '--payload-file', '/tmp/p.json', '--json'],
    stdout: '{"version":2,"action":"unchanged","reasonCode":"no-new-information"}',
  });
  // An UNRELATED command's created can never rescue the shared-write operation.
  const unrelated = ledgerCommand({
    argv: ['krx', 'memory', 'reconcile-profile', '--payload-file', '/tmp/p.json', '--json'],
    stdout: '{"version":1,"action":"created","reasonCode":"created-new-memory"}',
  });
  assert.deepEqual(
    reconcileTypedWriterWithState(
      scenario,
      [unchanged, unrelated],
      { action: 'unchanged', reasonCode: 'x' },
      'created',
    ),
    { action: 'unchanged', reasonCode: 'x' },
  );
  // No durable transition: the unchanged observation stays (a created claim would
  // contradict the independent state and must not be manufactured).
  assert.deepEqual(
    reconcileTypedWriterWithState(
      scenario,
      [unchanged],
      { action: 'unchanged', reasonCode: 'x' },
      'no-change',
    ),
    { action: 'unchanged', reasonCode: 'x' },
  );
  // Operation output that does not match the transition is never rescued.
  const createdOutput = ledgerCommand({
    argv: ['krx', 'memory', 'shared-write', '--payload-file', '/tmp/p.json', '--json'],
    stdout: '{"version":2,"action":"created","reasonCode":"created-new-memory"}',
  });
  assert.deepEqual(
    reconcileTypedWriterWithState(
      scenario,
      [createdOutput],
      { action: 'unchanged', reasonCode: 'x' },
      'updated',
    ),
    { action: 'unchanged', reasonCode: 'x' },
  );
  // no-write/proposed/blocked scenarios never reconcile (their contracts are untouched).
  for (const expectedDecision of ['no-write', 'proposed', 'blocked']) {
    assert.deepEqual(
      reconcileTypedWriterWithState(
        { ...scenario, expectedDecision },
        [createdOutput, unchanged],
        { action: 'unchanged', reasonCode: 'x' },
        'created',
      ),
      { action: 'unchanged', reasonCode: 'x' },
    );
  }
  // A real write observation is never overwritten.
  assert.deepEqual(
    reconcileTypedWriterWithState(
      scenario,
      [createdOutput],
      { action: 'created', reasonCode: 'created-new-memory' },
      'created',
    ),
    { action: 'created', reasonCode: 'created-new-memory' },
  );
});
