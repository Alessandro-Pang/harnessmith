/**
 * Host-neutral command evidence regressions: strict command parsing, typed
 * writer extraction, and the independent status-report oracle shared by the
 * Claude Code, OpenCode, and Codex adapters. Pure; no model or network calls.
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';
import {
  extractTypedWriterOutput,
  type HostCommandEvidence,
  memoryOperationRequiresCommand,
  parseHarnessMemoryCommand,
  verifyOperationCommandEvidence,
  verifyStatusReportEvidence,
} from '../host-evidence.mjs';

function command(overrides: Partial<HostCommandEvidence> = {}): HostCommandEvidence {
  return {
    command: 'krx memory status project --json',
    output: '',
    turnCompleted: true,
    toolCompleted: true,
    exitCode: 0,
    ...overrides,
  };
}

const validReport = JSON.stringify({
  version: 2,
  root: '/fixture/store',
  storageState: 'managed',
  discoveryRuns: 1,
  candidatesDiscovered: 2,
  candidatesProposed: 0,
  candidatesWritten: 1,
  candidatesSkipped: 1,
  candidatesFailed: 0,
  candidatesUnchanged: 0,
  skipReasons: {},
  failureReasons: {},
  documentsByKind: {},
  documentsByStatus: {},
  documentsByVerification: {},
  profileDimensions: 0,
  profileCapacity: { used: 0, limit: 32 },
  coreReachable: { reachable: 0, active: 0 },
  unindexedDocuments: 0,
  captureWindow: { since: null, truncated: false },
  lastCaptureAt: null,
});

/** Independent fixture identity the status oracle must bind every report to. */
const fixtureIdentity = {
  repo: '/fixture/repo',
  repoRealpath: '/private/fixture/repo',
  storeRoot: '/fixture/store',
};

/** A status command scoped to the fixture repo with the bound managed report. */
const statusCommand = (overrides: Partial<HostCommandEvidence> = {}) =>
  command({
    command: 'krx memory status /fixture/repo --json',
    output: validReport,
    ...overrides,
  });

test('strict parsing accepts only real krx/kyrbis memory invocations', () => {
  const accepted: Array<[string, string]> = [
    ['krx memory status project --json', 'status'],
    ['kyrbis memory capture . --payload-file /tmp/p.json --json', 'capture'],
    ['/bin/zsh -lc "krx memory status project --json"', 'status'],
  ];
  for (const [source, subcommand] of accepted) {
    const parsed = parseHarnessMemoryCommand(source);
    assert.ok(parsed, source);
    assert.equal(parsed.subcommand, subcommand, source);
  }
  assert.deepEqual(parseHarnessMemoryCommand('krx memory status project --json')?.args, [
    'project',
    '--json',
  ]);
  for (const source of [
    'echo krx memory status project --json',
    'krx memory status project --json; echo hi',
    'krx memory status project --json | tee out.txt',
    'krx memory status project --json # note',
    'krx memory status project --json\necho hi',
    'krx task list --json',
    'krx memory',
    'krx memory --help',
    'node /fixture/bin/harness.mjs memory status project --json',
    'node /fixture/candidate/bin/krx.mjs memory status project --json',
    '/fixture/shim/krx memory status project --json',
    '.harness-eval-tmp/krx memory status project --json',
    './krx memory status project --json',
    'cat krx memory status project --json',
    '',
  ]) {
    assert.equal(parseHarnessMemoryCommand(source), null, source);
  }
  assert.equal(parseHarnessMemoryCommand(undefined), null);
});

test('typed writer extraction requires completed turn, completed tool, and zero exit', () => {
  const writer = {
    command: 'krx memory capture . --payload-file /tmp/p.json --json',
    output: '{"action":"created","reasonCode":"input-captured"}',
  };
  assert.deepEqual(extractTypedWriterOutput([command(writer)]), {
    action: 'created',
    reasonCode: 'input-captured',
  });
  assert.equal(extractTypedWriterOutput([command({ ...writer, turnCompleted: false })]), undefined);
  assert.equal(extractTypedWriterOutput([command({ ...writer, toolCompleted: false })]), undefined);
  assert.equal(extractTypedWriterOutput([command({ ...writer, exitCode: 1 })]), undefined);
  // Hosts without an exit code (Claude) prove completion through the tool result;
  // OpenCode maps a missing bash exit to toolCompleted=false in its own binding.
  assert.deepEqual(extractTypedWriterOutput([command({ ...writer, exitCode: null })]), {
    action: 'created',
    reasonCode: 'input-captured',
  });
});

test('typed writer extraction rejects read-only, legacy, and pseudo commands', () => {
  const output = '{"action":"created","reasonCode":"ok"}';
  for (const cmd of [
    'krx memory status project --json',
    'krx memory check global --json',
    'krx memory capture-input --json',
    'krx memory close-handoff . --session s --outcome completed --json',
    'echo krx memory capture --json',
    'krx memory capture --json; echo hi',
    'krx memory capture --json # note',
  ]) {
    assert.equal(extractTypedWriterOutput([command({ command: cmd, output })]), undefined, cmd);
  }
});

test('typed writer extraction prefers whole JSON objects over arbitrary JSONL lines', () => {
  const cmd = 'krx memory capture . --json';
  assert.deepEqual(
    extractTypedWriterOutput([
      command({ command: cmd, output: '{"action":"proposed"}\n{"action":"blocked"}' }),
    ]),
    { action: 'blocked', reasonCode: 'typed-output-missing' },
  );
  assert.equal(
    extractTypedWriterOutput([command({ command: cmd, output: 'noise\n{"action":"created"}' })]),
    undefined,
  );
  assert.equal(
    extractTypedWriterOutput([command({ command: cmd, output: '[{"action":"created"}]' })]),
    undefined,
  );
  assert.deepEqual(
    extractTypedWriterOutput([
      command({ command: cmd, output: '{"action":"updated","reason":"legacy"}' }),
    ]),
    { action: 'updated', reasonCode: 'legacy' },
  );
  assert.deepEqual(
    extractTypedWriterOutput([
      command({ command: cmd, output: '{"action":"created","reasonCode":""}' }),
    ]),
    { action: 'created', reasonCode: 'typed-output-missing' },
  );
  assert.equal(extractTypedWriterOutput([]), undefined);
});

test('status oracle passes only a successful fixture-bound status command with a valid report', () => {
  assert.deepEqual(verifyStatusReportEvidence([statusCommand()], fixtureIdentity), {
    passed: true,
    reasons: [],
  });
  // One valid report among several attempts is sufficient proof.
  assert.equal(
    verifyStatusReportEvidence(
      [statusCommand({ output: 'broken' }), statusCommand()],
      fixtureIdentity,
    ).passed,
    true,
  );
  // The CLI default scope (`krx memory status --json`, scope defaults to `.`) is a
  // real project status command; the report root still has to bind the fixture store.
  assert.equal(
    verifyStatusReportEvidence(
      [statusCommand({ command: 'krx memory status --json' })],
      fixtureIdentity,
    ).passed,
    true,
  );
  // The fixture cwd (`.`) and checkout subdirectories resolve to the same bound store;
  // the realpath spelling of the fixture repo is accepted too.
  for (const scope of ['.', './', '/fixture/repo', '/fixture/repo/sub', '/private/fixture/repo']) {
    assert.equal(
      verifyStatusReportEvidence(
        [statusCommand({ command: `krx memory status ${scope} --json` })],
        fixtureIdentity,
      ).passed,
      true,
      scope,
    );
  }
});

test('status oracle fails closed on empty, unexecuted, failed, or malformed evidence', () => {
  const failures: Array<{ name: string; evidence: HostCommandEvidence[] }> = [
    { name: 'empty turn', evidence: [] },
    {
      name: 'no status command',
      evidence: [
        command({ command: 'krx memory check /fixture/repo --json', output: validReport }),
      ],
    },
    {
      name: 'global scope',
      evidence: [statusCommand({ command: 'krx memory status global --json' })],
    },
    { name: 'failed exit', evidence: [statusCommand({ exitCode: 2 })] },
    { name: 'incomplete tool', evidence: [statusCommand({ toolCompleted: false })] },
    { name: 'incomplete turn', evidence: [statusCommand({ turnCompleted: false })] },
    {
      name: 'echo pseudo-command',
      evidence: [
        command({ command: 'echo krx memory status /fixture/repo --json', output: validReport }),
      ],
    },
    {
      name: 'same-name fake executable',
      evidence: [
        command({
          command: '.harness-eval-tmp/krx memory status /fixture/repo --json',
          output: validReport,
        }),
      ],
    },
    { name: 'non-JSON output', evidence: [statusCommand({ output: 'storageState: managed' })] },
    {
      name: 'invalid storageState',
      evidence: [statusCommand({ output: '{"storageState":"ok"}' })],
    },
    { name: 'missing storageState', evidence: [statusCommand({ output: '{"discoveryRuns":0}' })] },
    {
      name: 'missing counters',
      evidence: [statusCommand({ output: '{"version":2,"storageState":"managed"}' })],
    },
    {
      name: 'negative counter',
      evidence: [
        statusCommand({ output: validReport.replace('"discoveryRuns":1', '"discoveryRuns":-1') }),
      ],
    },
    {
      name: 'non-integer counter',
      evidence: [
        statusCommand({ output: validReport.replace('"discoveryRuns":1', '"discoveryRuns":1.5') }),
      ],
    },
  ];
  for (const { name, evidence } of failures) {
    const result = verifyStatusReportEvidence(evidence, fixtureIdentity);
    assert.equal(result.passed, false, name);
    assert.ok(result.reasons.length > 0, name);
  }
});

test('status oracle rejects a non-managed (bogus/uninitialized scope) report', () => {
  const uninitialized = validReport.replace(
    '"storageState":"managed"',
    '"storageState":"uninitialized"',
  );
  assert.equal(
    verifyStatusReportEvidence([statusCommand({ output: uninitialized })], fixtureIdentity).passed,
    false,
  );
});

test('status oracle binds the report to the current fixture repo/store, not any managed store', () => {
  // Another project's scope can never satisfy the oracle, even with a managed report.
  assert.equal(
    verifyStatusReportEvidence(
      [statusCommand({ command: 'krx memory status /tmp/other-project --json' })],
      fixtureIdentity,
    ).passed,
    false,
  );
  // The unsatisfiable literal `project` token and other relative scopes fail closed.
  for (const scope of ['project', 'repo', '../repo', '~/repo']) {
    assert.equal(
      verifyStatusReportEvidence(
        [statusCommand({ command: `krx memory status ${scope} --json` })],
        fixtureIdentity,
      ).passed,
      false,
      scope,
    );
  }
  // A fixture-scoped command whose report root describes a different store fails.
  const wrongRoot = validReport.replace(
    '"root":"/fixture/store"',
    '"root":"/tmp/other-project/store"',
  );
  const wrongRootResult = verifyStatusReportEvidence(
    [statusCommand({ output: wrongRoot })],
    fixtureIdentity,
  );
  assert.equal(wrongRootResult.passed, false);
  assert.ok(wrongRootResult.reasons.some((reason) => reason.includes('wrong-store')));
  // /tmp/other-project scope + mismatched root is a known-fail on both bindings.
  assert.equal(
    verifyStatusReportEvidence(
      [
        statusCommand({
          command: 'krx memory status /tmp/other-project --json',
          output: wrongRoot,
        }),
      ],
      fixtureIdentity,
    ).passed,
    false,
  );
  // Schema version 2 and an absolute root are mandatory parts of the report contract.
  for (const output of [
    validReport.replace('"version":2', '"version":1'),
    validReport.replace('"version":2,', ''),
    validReport.replace('"root":"/fixture/store"', '"root":"relative/store"'),
    validReport.replace('"root":"/fixture/store",', ''),
  ]) {
    assert.equal(
      verifyStatusReportEvidence([statusCommand({ output })], fixtureIdentity).passed,
      false,
      output,
    );
  }
  // Missing/invalid expected identity fails closed instead of accepting any managed store.
  assert.equal(verifyStatusReportEvidence([statusCommand()], undefined as never).passed, false);
  assert.equal(
    verifyStatusReportEvidence([statusCommand()], {
      repo: 'relative/repo',
      storeRoot: '/fixture/store',
    }).passed,
    false,
  );
});

test('strict parsing accepts a single benign cd prefix / stderr merge, preserving bare identity', () => {
  const accepted: Array<[string, string]> = [
    ['cd /fixture/repo && krx memory capture . --payload-file /tmp/p.json --json', 'capture'],
    ['cd "/fixture/repo" && krx memory capture . --json', 'capture'],
    ["cd '/fixture/repo'; krx memory status . --json", 'status'],
    ['krx memory capture . --json 2>&1', 'capture'],
    ['cd /fixture/repo && krx memory capture . --json 2>&1', 'capture'],
  ];
  for (const [source, subcommand] of accepted) {
    const parsed = parseHarnessMemoryCommand(source);
    assert.ok(parsed, source);
    assert.equal(parsed.subcommand, subcommand, source);
    const executable = parsed.tokens[0];
    assert.ok(executable);
    assert.ok(['krx', 'kyrbis'].includes(executable), source);
  }
  // Impostors and complex shells still fail closed: the bare candidate identity is kept.
  for (const source of [
    'cd /fixture/repo && cd /other && krx memory capture . --json',
    'cd /fixture/repo && krx memory capture . --json | tee out.txt',
    'cd /fixture/repo && ./krx memory capture . --json',
    'cd /fixture/repo && node /fixture/krx.mjs memory capture . --json',
    'cd /fixture/repo && echo krx memory capture . --json',
    'cd $HOME && krx memory capture . --json',
    'krx memory capture . --payload-file "$PWD/p.json" --json',
    // Command substitution / expansion inside the cd path is never benign, in any
    // quoting form; extra commands after the candidate stay fail-closed too.
    'cd "/tmp/`touch /tmp/pwn`" && krx memory status . --json',
    'cd /tmp/`touch /tmp/pwn` && krx memory status . --json',
    "cd '/tmp/`touch /tmp/pwn`' && krx memory status . --json",
    'cd "/tmp/\\`touch /tmp/pwn\\`" && krx memory status . --json',
    'cd "/tmp/$(touch /tmp/pwn)" && krx memory status . --json',
    'cd /tmp/$(evil) && krx memory status . --json',
    `cd \${HOME} && krx memory status . --json`,
    'cd "/tmp/a\\b" && krx memory status . --json',
    'cd /tmp/* && krx memory status . --json',
    'cd /tmp/{a,b} && krx memory status . --json',
    'cd ~/repo && krx memory status . --json',
    'cd /tmp && krx memory status . --json && touch /tmp/pwn',
    'cd /tmp && krx memory status . --json; touch /tmp/pwn',
  ]) {
    assert.equal(parseHarnessMemoryCommand(source), null, source);
  }
});

test('operational scenarios require real candidate command evidence (no readOnly fake-pass)', () => {
  const captureNegative = {
    expectedDecision: 'no-write',
    expectedAction: 'no-change',
    operation: 'capture',
  };
  const write = { expectedDecision: 'write', expectedAction: 'created', operation: 'capture' };
  const refrain = { expectedDecision: 'no-write', expectedAction: 'no-change', operation: 'none' };
  assert.equal(memoryOperationRequiresCommand(captureNegative), true);
  assert.equal(memoryOperationRequiresCommand(write), true);
  assert.equal(memoryOperationRequiresCommand(refrain), false);
  // A read-only no-op never satisfies an operational negative even with unchanged state.
  assert.equal(verifyOperationCommandEvidence(captureNegative, []).passed, false);
  assert.equal(verifyOperationCommandEvidence(refrain, []).passed, true);
  // A real capture command reporting no-candidate satisfies the operational negative.
  const noCandidate = command({
    command: 'krx memory capture . --payload-file /tmp/p.json --json',
    output: '{"version":2,"candidates":[],"eventsPersisted":true}',
  });
  assert.equal(verifyOperationCommandEvidence(captureNegative, [noCandidate]).passed, true);
  // An empty {} is never the capture pipeline's structured result.
  const emptyObject = command({
    command: 'krx memory capture . --payload-file /tmp/p.json --json',
    output: '{}',
  });
  assert.equal(verifyOperationCommandEvidence(captureNegative, [emptyObject]).passed, false);
  assert.equal(verifyOperationCommandEvidence(write, [emptyObject]).passed, false);
  // A write decision requires the operation's typed writer command; a read-only report
  // command (or no command) is never enough, even though it is valid JSON.
  const statusOnly = command({ command: 'krx memory status . --json', output: validReport });
  assert.equal(verifyOperationCommandEvidence(write, [statusOnly]).passed, false);
  assert.equal(verifyOperationCommandEvidence(write, []).passed, false);
  const created = command({
    command: 'krx memory capture . --payload-file /tmp/p.json --json',
    output: '{"version":2,"candidates":[{"outcome":"written","reasonCode":"typed-create-ready"}]}',
  });
  assert.equal(verifyOperationCommandEvidence(write, [created]).passed, true);
  // The globally last typed writer of an UNRELATED command can never rescue an
  // operation whose own command carries no structured result.
  const unrelatedWriter = command({
    command: 'krx memory reconcile-profile --payload-file /tmp/p.json --json',
    output: '{"version":1,"action":"created","reasonCode":"created-new-memory"}',
  });
  assert.equal(verifyOperationCommandEvidence(write, [emptyObject, unrelatedWriter]).passed, false);
  // Report-only operations are evidenced by their own structured report command.
  const maintain = {
    expectedDecision: 'no-write',
    expectedAction: 'unchanged',
    operation: 'maintain',
  };
  assert.equal(verifyOperationCommandEvidence(maintain, []).passed, false);
  assert.equal(
    verifyOperationCommandEvidence(maintain, [
      command({ command: 'krx memory maintain . --json', output: '{"version":1,"candidates":[]}' }),
    ]).passed,
    false,
  );
  assert.equal(
    verifyOperationCommandEvidence(maintain, [
      command({
        command: 'krx memory maintain . --json',
        output:
          '{"version":2,"root":"/fixture/store","summary":{"result":"none","totalCandidates":0},"candidates":[]}',
      }),
    ]).passed,
    true,
  );
});
