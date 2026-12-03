/**
 * Option-aware status oracle regressions: the unified `--project <path>` scope flag
 * (space and `=` spellings) binds exactly like an explicit positional scope, while
 * path/cwd/root/managed bindings stay unchanged. Pure; no model or network calls.
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';
import {
  type HostCommandEvidence,
  projectScopeFlag,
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

test('status oracle is option-aware: --project <fixture> binds like an explicit scope', () => {
  const textProject = (command: string, overrides: Partial<HostCommandEvidence> = {}) => ({
    command,
    output: validReport,
    turnCompleted: true,
    toolCompleted: true,
    exitCode: 0,
    turn: 0,
    ...overrides,
  });
  // The unified scope flag (space and `=` spellings) addresses the fixture repo.
  for (const command of [
    'krx memory status --project /fixture/repo --json',
    'krx memory status --project=/fixture/repo --json',
    'krx memory status --json --project /fixture/repo',
    'krx memory status --project /fixture/repo/sub --json',
    'krx memory status --project /private/fixture/repo --json',
  ]) {
    assert.deepEqual(
      verifyStatusReportEvidence([textProject(command)], fixtureIdentity),
      { passed: true, reasons: [] },
      command,
    );
  }
  // Ledger path: an absolute --project path inside the repo binds even from an
  // outside cwd (the explicit path, not the cwd, addresses the fixture store).
  const ledgerProject = (cwd: string, argv: string[]): HostCommandEvidence => ({
    command: 'krx memory status --project /fixture/repo --json',
    output: validReport,
    turnCompleted: true,
    toolCompleted: true,
    exitCode: 0,
    turn: 0,
    invocation: { argv, cwd, stdout: validReport, stderr: '' } as never,
  });
  assert.equal(
    verifyStatusReportEvidence(
      [
        ledgerProject('/tmp/elsewhere', [
          'krx',
          'memory',
          'status',
          '--project',
          '/fixture/repo',
          '--json',
        ]),
      ],
      fixtureIdentity,
    ).passed,
    true,
  );
  // --project . keeps the default-scope contract: the real process cwd must bind.
  for (const cwd of ['/fixture/repo', '/fixture/repo/sub', '/private/fixture/repo']) {
    assert.equal(
      verifyStatusReportEvidence(
        [ledgerProject(cwd, ['krx', 'memory', 'status', '--project', '.', '--json'])],
        fixtureIdentity,
      ).passed,
      true,
      cwd,
    );
  }
  for (const cwd of ['/tmp/other-project', '/']) {
    assert.equal(
      verifyStatusReportEvidence(
        [ledgerProject(cwd, ['krx', 'memory', 'status', '--project', '.', '--json'])],
        fixtureIdentity,
      ).passed,
      false,
      `${cwd} dot`,
    );
  }
  // The report root/managed bindings are unchanged for the option form.
  const wrongRoot = validReport.replace('"root":"/fixture/store"', '"root":"/tmp/other/store"');
  assert.equal(
    verifyStatusReportEvidence(
      [textProject('krx memory status --project /fixture/repo --json', { output: wrongRoot })],
      fixtureIdentity,
    ).passed,
    false,
  );
  // Known-fail: another project's path, global, relative/missing values, duplicates,
  // and any other flag stay fail-closed.
  for (const command of [
    'krx memory status --project /tmp/other-project --json',
    'krx memory status --project global --json',
    'krx memory status --project repo --json',
    'krx memory status --project ../repo --json',
    'krx memory status --project ~/repo --json',
    'krx memory status --project --json',
    'krx memory status --project /fixture/repo --project /fixture/repo --json',
    'krx memory status --project /fixture/repo . --json',
    'krx memory status . --project /fixture/repo --json',
    'krx memory status --global --json',
    'krx memory status --project /fixture/repo --json --verbose',
    'krx memory status --project=/tmp/other-project --json',
  ]) {
    const result = verifyStatusReportEvidence([textProject(command)], fixtureIdentity);
    assert.equal(result.passed, false, command);
    assert.ok(result.reasons.length > 0, command);
  }
  // The operation gate binds the --project option scope exactly like a positional one.
  const scenario = {
    expectedDecision: 'no-write',
    expectedAction: 'no-change',
    operation: 'status',
  };
  const projectFixture = { ...fixtureIdentity, scope: 'project' as const };
  assert.equal(
    verifyOperationCommandEvidence(
      scenario,
      [
        ledgerProject('/tmp/elsewhere', [
          'krx',
          'memory',
          'status',
          '--project',
          '/fixture/repo',
          '--json',
        ]),
      ],
      projectFixture,
    ).passed,
    true,
  );
  assert.equal(
    verifyOperationCommandEvidence(
      scenario,
      [
        ledgerProject('/fixture/repo', [
          'krx',
          'memory',
          'status',
          '--project',
          '/tmp/other-project',
          '--json',
        ]),
      ],
      projectFixture,
    ).passed,
    false,
  );
});

test('operation gate is option-aware: a single --project at any legal position binds the fixture from an outside cwd', () => {
  const scenario = {
    expectedDecision: 'no-write',
    expectedAction: 'no-change',
    operation: 'status',
  };
  const projectFixture = { ...fixtureIdentity, scope: 'project' as const };
  const ledgerStatus = (cwd: string, argv: string[]): HostCommandEvidence => ({
    command: 'krx memory status --json',
    output: validReport,
    turnCompleted: true,
    toolCompleted: true,
    exitCode: 0,
    turn: 0,
    invocation: { argv, cwd, stdout: validReport, stderr: '' } as never,
  });
  const binds = (cwd: string, argv: string[]) =>
    verifyOperationCommandEvidence(scenario, [ledgerStatus(cwd, argv)], projectFixture).passed;
  // The unified scope flag binds like an explicit positional scope regardless of where
  // it sits relative to --json (before/after, space/`=` spelling, subdirectory, realpath),
  // even when the real process cwd is OUTSIDE the fixture checkout.
  for (const argv of [
    ['krx', 'memory', 'status', '--json', '--project', '/fixture/repo'],
    ['krx', 'memory', 'status', '--json', '--project=/fixture/repo'],
    ['krx', 'memory', 'status', '--json', '--project', '/fixture/repo/sub'],
    ['krx', 'memory', 'status', '--json', '--project', '/private/fixture/repo'],
    ['krx', 'memory', 'status', '--project', '/fixture/repo', '--json'],
    ['krx', 'memory', 'status', '--project=/fixture/repo', '--json'],
  ]) {
    assert.equal(binds('/tmp/elsewhere', argv), true, JSON.stringify(argv));
  }
  // --project . keeps the default-scope contract: the real process cwd must bind.
  assert.equal(
    binds('/fixture/repo', ['krx', 'memory', 'status', '--json', '--project', '.']),
    true,
  );
  assert.equal(
    binds('/tmp/elsewhere', ['krx', 'memory', 'status', '--json', '--project', '.']),
    false,
  );
  // Fail closed: duplicate/missing/flag-shaped/empty value, --global or positional
  // conflict, and an absolute path outside the fixture repo never bind.
  for (const argv of [
    [
      'krx',
      'memory',
      'status',
      '--json',
      '--project',
      '/fixture/repo',
      '--project',
      '/fixture/repo',
    ],
    ['krx', 'memory', 'status', '--json', '--project', '/fixture/repo', '--project=/fixture/repo'],
    ['krx', 'memory', 'status', '--json', '--project'],
    ['krx', 'memory', 'status', '--json', '--project', '--json'],
    ['krx', 'memory', 'status', '--json', '--project='],
    ['krx', 'memory', 'status', '--json', '--project', '/fixture/repo', '--global'],
    ['krx', 'memory', 'status', '/fixture/repo', '--json', '--project', '/fixture/repo'],
    ['krx', 'memory', 'status', '--json', '--project', '/tmp/other-project'],
    ['krx', 'memory', 'status', '--json', '--project', 'global'],
  ]) {
    assert.equal(binds('/tmp/elsewhere', argv), false, JSON.stringify(argv));
  }
  // A default/dot scope from an outside cwd still fails (cwd binding unchanged).
  assert.equal(binds('/tmp/elsewhere', ['krx', 'memory', 'status', '--json']), false);
  assert.equal(binds('/fixture/repo', ['krx', 'memory', 'status', '--json']), true);
});

test('projectScopeFlag extracts a single --project at any legal position and fails closed on malformed grammar', () => {
  // Absent flag keeps the positional/default contract (undefined, not null).
  assert.equal(projectScopeFlag(['--json']), undefined);
  assert.equal(projectScopeFlag(['.', '--json']), undefined);
  assert.equal(projectScopeFlag([]), undefined);
  // Single well-formed option, space/`=` spelling, before/after --json and other flags.
  assert.equal(projectScopeFlag(['--project', '/repo', '--json']), '/repo');
  assert.equal(projectScopeFlag(['--json', '--project', '/repo']), '/repo');
  assert.equal(projectScopeFlag(['--project=/repo', '--json']), '/repo');
  assert.equal(projectScopeFlag(['--json', '--project=/repo']), '/repo');
  assert.equal(
    projectScopeFlag(['--payload-file', '/tmp/p.json', '--project', '/repo', '--json']),
    '/repo',
  );
  assert.equal(projectScopeFlag(['--project', '.', '--json']), '.');
  assert.equal(projectScopeFlag(['--project', 'global', '--json']), 'global');
  // The option value is consumed, never re-scanned as a flag.
  assert.equal(projectScopeFlag(['--project', '/repo', '--project=/repo']), null);
  // Duplicate / missing / flag-shaped / empty value fail closed.
  assert.equal(projectScopeFlag(['--project', '/a', '--project', '/b', '--json']), null);
  assert.equal(projectScopeFlag(['--project', '/a', '--project=/b', '--json']), null);
  assert.equal(projectScopeFlag(['--project']), null);
  assert.equal(projectScopeFlag(['--json', '--project']), null);
  assert.equal(projectScopeFlag(['--project', '--json']), null);
  assert.equal(projectScopeFlag(['--project', '-x', '--json']), null);
  assert.equal(projectScopeFlag(['--project=', '--json']), null);
  // --global is mutually exclusive with --project.
  assert.equal(projectScopeFlag(['--project', '/repo', '--global', '--json']), null);
  assert.equal(projectScopeFlag(['--global', '--project=/repo', '--json']), null);
  // --global alone is not a --project option (caller handles it separately).
  assert.equal(projectScopeFlag(['--global', '--json']), undefined);
});
