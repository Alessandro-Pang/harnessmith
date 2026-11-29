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
  parseHarnessMemoryCommand,
  verifyStatusReportEvidence,
} from '../memory/host-evidence.mjs';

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
  root: '/fixture/project',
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

test('strict parsing accepts only real krx/kyrbis memory invocations', () => {
  const accepted: Array<[string, string]> = [
    ['krx memory status project --json', 'status'],
    ['kyrbis memory capture . --payload-file /tmp/p.json --json', 'capture'],
    ['/fixture/shim/krx memory reconcile-profile --json', 'reconcile-profile'],
    ['node /fixture/candidate/bin/krx.mjs memory status project --json', 'status'],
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

test('status oracle passes only a successful project status command with a valid report', () => {
  assert.deepEqual(verifyStatusReportEvidence([command({ output: validReport })]), {
    passed: true,
    reasons: [],
  });
  assert.equal(
    verifyStatusReportEvidence([
      command({
        command: 'node /fixture/candidate/bin/krx.mjs memory status project --json',
        output: validReport,
      }),
    ]).passed,
    true,
  );
  // One valid report among several attempts is sufficient proof.
  assert.equal(
    verifyStatusReportEvidence([command({ output: 'broken' }), command({ output: validReport })])
      .passed,
    true,
  );
});

test('status oracle fails closed on empty, unexecuted, failed, or malformed evidence', () => {
  const failures: Array<{ name: string; evidence: HostCommandEvidence[] }> = [
    { name: 'empty turn', evidence: [] },
    {
      name: 'no status command',
      evidence: [command({ command: 'krx memory check project --json', output: validReport })],
    },
    {
      name: 'global scope',
      evidence: [command({ command: 'krx memory status global --json', output: validReport })],
    },
    {
      name: 'default scope',
      evidence: [command({ command: 'krx memory status --json', output: validReport })],
    },
    { name: 'failed exit', evidence: [command({ output: validReport, exitCode: 2 })] },
    { name: 'incomplete tool', evidence: [command({ output: validReport, toolCompleted: false })] },
    { name: 'incomplete turn', evidence: [command({ output: validReport, turnCompleted: false })] },
    {
      name: 'echo pseudo-command',
      evidence: [
        command({ command: 'echo krx memory status project --json', output: validReport }),
      ],
    },
    { name: 'non-JSON output', evidence: [command({ output: 'storageState: managed' })] },
    { name: 'invalid storageState', evidence: [command({ output: '{"storageState":"ok"}' })] },
    { name: 'missing storageState', evidence: [command({ output: '{"discoveryRuns":0}' })] },
    {
      name: 'missing counters',
      evidence: [command({ output: '{"version":2,"storageState":"managed"}' })],
    },
    {
      name: 'negative counter',
      evidence: [
        command({ output: validReport.replace('"discoveryRuns":1', '"discoveryRuns":-1') }),
      ],
    },
    {
      name: 'non-integer counter',
      evidence: [
        command({ output: validReport.replace('"discoveryRuns":1', '"discoveryRuns":1.5') }),
      ],
    },
  ];
  for (const { name, evidence } of failures) {
    const result = verifyStatusReportEvidence(evidence);
    assert.equal(result.passed, false, name);
    assert.ok(result.reasons.length > 0, name);
  }
});
