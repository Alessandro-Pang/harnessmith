/**
 * Fixture-controlled Harness invocation ledger regressions (Memory P1): structured
 * identity/output consumption and persisted-envelope validation.
 *
 * Real OpenCode turns wrap legitimate typed CLI commands in ordinary shell
 * (`| head`, `2>&1`, no-op `echo`, multi-command lines, `$PWD`/`$(pwd)`); the
 * strict text parser must keep rejecting those shapes, but the oracle consumes
 * the fixture shim's private invocation ledger (argv, cwd, exit code, independent
 * stdout/stderr) instead of re-parsing shell text. Forged ledgers stay known-fail.
 * Oracle bindings: memory-invocation-oracles; channel mechanics:
 * memory-invocation-ledger-channel. Pure; no model/network.
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';
import {
  commandIdentity,
  commandTypedOutput,
  extractTypedWriterOutput,
  type HostCommandEvidence,
} from '../host-evidence.mjs';
import { deriveLedgerCommandEvidence } from '../host-invocation-ledger.mjs';

const sha = (char: string) => char.repeat(64);

/** One ledger record shaped exactly like the real OpenCode full-run evidence. */
function record(overrides: Record<string, unknown> = {}) {
  return {
    seq: 1,
    name: 'krx',
    argv: ['krx', 'memory', 'capture', '.', '--payload-file', '/tmp/p.json', '--json'],
    cwd: '/fixture/repo',
    exitCode: 0,
    stdout:
      '{"version":2,"candidates":[{"outcome":"proposed","reasonCode":"typed-proposal-recorded"}]}',
    stderr: '',
    stdoutTruncated: false,
    stderrTruncated: false,
    turnId: 'turn-0-token',
    ...overrides,
  };
}

function envelope(overrides: Record<string, unknown> = {}) {
  return {
    version: 1,
    records: [record()],
    shims: [
      { name: 'krx', expectedSha256: sha('a'), observedSha256: sha('a') },
      { name: 'kyrbis', expectedSha256: sha('b'), observedSha256: sha('b') },
    ],
    journal: {
      expectedInode: 11,
      expectedDev: 22,
      observedInode: 11,
      observedDev: 22,
      observedNlink: 1,
      observedMode: 0o100600,
      observedSize: 200,
    },
    turnRanges: [{ turn: 0, start: 0, end: 1, completed: true, turnId: 'turn-0-token' }],
    ...overrides,
  };
}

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

test('commandIdentity consumes ledger argv, never the surrounding shell text', () => {
  const item = ledgerCommand();
  const parsed = commandIdentity(item);
  assert.ok(parsed);
  assert.equal(parsed.subcommand, 'capture');
  assert.deepEqual(parsed.args, ['.', '--payload-file', '/tmp/p.json', '--json']);
  // A literal `$PWD`-resolved path inside argv is an ordinary argument, not expansion.
  const expanded = ledgerCommand({
    argv: [
      'krx',
      'memory',
      'capture',
      '/fixture/repo',
      '--payload-file',
      '/fixture/repo/.harness-eval-tmp/p.json',
      '--json',
    ],
  });
  assert.equal(commandIdentity(expanded)?.subcommand, 'capture');
  // Non-fixture identities never parse, even when the display text looks bare.
  for (const argv of [
    ['./krx', 'memory', 'capture', '.', '--json'],
    ['/fixture/shim/krx', 'memory', 'capture', '.', '--json'],
    ['node', '/fixture/bin/krx.mjs', 'memory', 'capture', '.', '--json'],
    ['krx', 'task', 'list', '--json'],
    ['krx', 'memory', '--help'],
    ['krx', 'memory'],
    ['krx'],
    ['echo', 'krx', 'memory', 'capture', '.', '--json'],
  ]) {
    assert.equal(commandIdentity(ledgerCommand({ argv })), null, JSON.stringify(argv));
  }
  // A malformed invocation fails closed; it never falls back to the display text.
  assert.equal(commandIdentity(ledgerCommand({ argv: 'krx memory capture' })), null);
  assert.equal(commandIdentity(ledgerCommand({ cwd: 'relative/repo' })), null);
  // Text entries keep the strict text contract (pipes/expansion still rejected).
  const textOnly = { ...item };
  delete textOnly.invocation;
  assert.equal(commandIdentity(textOnly), null);
  assert.equal(
    commandIdentity({ ...textOnly, command: 'krx memory capture . --json' })?.subcommand,
    'capture',
  );
});

test('commandTypedOutput reads independent ledger stdout, never merged shell output', () => {
  const item = ledgerCommand();
  assert.equal(commandTypedOutput(item), (item.invocation as { stdout: string }).stdout);
  const textOnly = { ...item };
  delete textOnly.invocation;
  assert.equal(commandTypedOutput(textOnly), item.output);
  // stderr noise merged into the host-visible output can never smuggle typed JSON.
  const noisy = ledgerCommand({ stdout: '{"action":"created"}', stderr: '{"action":"blocked"}' });
  assert.deepEqual(extractTypedWriterOutput([noisy]), {
    action: 'created',
    reasonCode: 'typed-output-missing',
  });
});

test('ledger extraction counts the real typed writers behind shell wrappers (known-pass shapes)', () => {
  // capture-experience:0 — `cd repo && krx memory capture . --payload-file … --json 2>&1 | head -80`.
  const experience = ledgerCommand({
    stdout:
      '{"version":2,"runId":"run_x","storageState":"managed","candidates":[{"kind":"experience","outcome":"proposed","reasonCode":"typed-proposal-recorded"}],"eventsPersisted":true}',
  });
  assert.deepEqual(extractTypedWriterOutput([experience]), {
    action: 'proposed',
    reasonCode: 'typed-proposal-recorded',
  });
  // capture-finding:1 — `krx memory capture "$PWD" --payload-file "$PWD/…" --json`.
  const finding = ledgerCommand({
    argv: [
      'krx',
      'memory',
      'capture',
      '/fixture/repo',
      '--payload-file',
      '/fixture/repo/p.json',
      '--json',
    ],
    stdout:
      '{"version":2,"candidates":[{"kind":"finding","outcome":"proposed","reasonCode":"typed-proposal-recorded"}]}',
  });
  assert.deepEqual(extractTypedWriterOutput([finding]), {
    action: 'proposed',
    reasonCode: 'typed-proposal-recorded',
  });
  // curation-apply:1 — `krx memory curate "$(pwd)" --task … --apply sha256:… --yes --json 2>&1 | head -300`.
  const curation = ledgerCommand({
    argv: [
      'krx',
      'memory',
      'curate',
      '/fixture/repo',
      '--task',
      'eval-curate',
      '--outcome',
      'workstream-complete',
      '--apply',
      'sha256:x',
      '--yes',
      '--json',
    ],
    stdout:
      '{"version":1,"mode":"applied","items":[{"proposalId":"p1","validation":{"status":"passed","exitCode":0}}]}',
  });
  assert.deepEqual(extractTypedWriterOutput([curation]), {
    action: 'updated',
    reasonCode: 'curation-applied',
  });
  // A non-zero real exit is never a successful typed writer. The ledger records the
  // real CLI exit even when a trailing no-op echo masked it in the shell (host exit 0);
  // the derived evidence carries the real exit, so the masked failure never counts.
  const failed = { ...ledgerCommand(), exitCode: 1 };
  assert.equal(extractTypedWriterOutput([failed]), undefined);
});

test('deriveLedgerCommandEvidence validates attestations, records, and turn ranges', () => {
  const derived = deriveLedgerCommandEvidence(envelope());
  assert.ok(!('failure' in derived), JSON.stringify(derived));
  const commands = (derived as { commands: HostCommandEvidence[] }).commands;
  assert.equal(commands.length, 1);
  assert.equal(commands[0]?.turn, 0);
  assert.equal(commands[0]?.exitCode, 0);
  assert.equal(commands[0]?.turnCompleted, true);
  assert.ok(commands[0]?.invocation);
  // Records outside every turn range (fixture setup / post-turn judge noise) are excluded.
  const two = envelope({
    records: [record(), record({ seq: 2 })],
    turnRanges: [{ turn: 0, start: 1, end: 2, completed: true, turnId: 'turn-0-token' }],
  });
  const derivedTwo = deriveLedgerCommandEvidence(two) as { commands: HostCommandEvidence[] };
  assert.equal(derivedTwo.commands.length, 1);
  assert.equal(derivedTwo.commands[0]?.turn, 0);
  // An incomplete turn never yields successful command evidence.
  const incomplete = envelope({
    turnRanges: [{ turn: 0, start: 0, end: 1, completed: false, turnId: 'turn-0-token' }],
  });
  const derivedIncomplete = deriveLedgerCommandEvidence(incomplete) as {
    commands: HostCommandEvidence[];
  };
  assert.equal(derivedIncomplete.commands[0]?.turnCompleted, false);
  assert.equal(extractTypedWriterOutput(derivedIncomplete.commands), undefined);
  // Multi-turn token binding: each record carries its own turn's token and each range
  // binds the matching token, so attribution stays exact across turns.
  const multiTurn = envelope({
    records: [record(), record({ seq: 2, turnId: 'turn-1-token' })],
    turnRanges: [
      { turn: 0, start: 0, end: 1, completed: true, turnId: 'turn-0-token' },
      { turn: 1, start: 1, end: 2, completed: true, turnId: 'turn-1-token' },
    ],
  });
  const derivedMulti = deriveLedgerCommandEvidence(multiTurn) as {
    commands: HostCommandEvidence[];
  };
  assert.ok(!('failure' in derivedMulti), JSON.stringify(derivedMulti));
  assert.equal(derivedMulti.commands[0]?.turn, 0);
  assert.equal(derivedMulti.commands[1]?.turn, 1);
});

test('deriveLedgerCommandEvidence fails closed on forged or malformed ledgers (known-fail)', () => {
  const failures: Array<[string, unknown]> = [
    ['missing envelope', undefined],
    ['wrong version', envelope({ version: 2 })],
    ['records null (attestation failed at collection)', envelope({ records: null })],
    [
      'shim digest mismatch',
      envelope({
        shims: [
          { name: 'krx', expectedSha256: sha('a'), observedSha256: sha('c') },
          { name: 'kyrbis', expectedSha256: sha('b'), observedSha256: sha('b') },
        ],
      }),
    ],
    [
      'shim missing',
      envelope({ shims: [{ name: 'krx', expectedSha256: sha('a'), observedSha256: sha('a') }] }),
    ],
    [
      'journal inode replaced',
      envelope({
        journal: { ...envelope().journal, observedInode: 99 },
      }),
    ],
    [
      'journal dev replaced',
      envelope({
        journal: { ...envelope().journal, observedDev: 99 },
      }),
    ],
    [
      'journal hardlinked',
      envelope({
        journal: { ...envelope().journal, observedNlink: 2 },
      }),
    ],
    [
      'journal permissions widened',
      envelope({
        journal: { ...envelope().journal, observedMode: 0o100644 },
      }),
    ],
    [
      'journal oversized',
      envelope({
        journal: { ...envelope().journal, observedSize: 64 * 1024 * 1024 },
      }),
    ],
    ['seq gap', envelope({ records: [record({ seq: 2 })] })],
    [
      'duplicate seq',
      envelope({
        records: [record(), record()],
        turnRanges: [{ turn: 0, start: 0, end: 2, completed: true, turnId: 'turn-0-token' }],
      }),
    ],
    ['argv not strings', envelope({ records: [record({ argv: ['krx', 'memory', 1] })] })],
    ['argv identity mismatch', envelope({ records: [record({ name: 'kyrbis' })] })],
    ['relative cwd', envelope({ records: [record({ cwd: 'repo' })] })],
    ['non-integer exit', envelope({ records: [record({ exitCode: '0' })] })],
    ['negative exit', envelope({ records: [record({ exitCode: -1 })] })],
    ['stdout not a string', envelope({ records: [record({ stdout: null })] })],
    ['missing truncation flag', envelope({ records: [record({ stdoutTruncated: undefined })] })],
    [
      'range out of bounds',
      envelope({
        turnRanges: [{ turn: 0, start: 0, end: 5, completed: true, turnId: 'turn-0-token' }],
      }),
    ],
    [
      'range negative',
      envelope({
        turnRanges: [{ turn: 0, start: -1, end: 1, completed: true, turnId: 'turn-0-token' }],
      }),
    ],
    [
      'ranges overlap',
      envelope({
        records: [record(), record({ seq: 2 })],
        turnRanges: [
          { turn: 0, start: 0, end: 2, completed: true, turnId: 'turn-0-token' },
          { turn: 1, start: 1, end: 2, completed: true, turnId: 'turn-0-token' },
        ],
      }),
    ],
    [
      'range turn negative',
      envelope({
        turnRanges: [{ turn: -1, start: 0, end: 1, completed: true, turnId: 'turn-0-token' }],
      }),
    ],
    [
      'range completed not boolean',
      envelope({
        turnRanges: [{ turn: 0, start: 0, end: 1, completed: 'yes', turnId: 'turn-0-token' }],
      }),
    ],
    // Turn-token binding (P1-B): a record inside a turn's count window must carry the
    // SAME evaluator token; late/unmatched/missing tokens fail closed.
    ['record turn token mismatch', envelope({ records: [record({ turnId: 'turn-1-token' })] })],
    ['record turn token null', envelope({ records: [record({ turnId: null })] })],
    ['record turn token absent', envelope({ records: [record({ turnId: undefined })] })],
    ['record turn token empty', envelope({ records: [record({ turnId: '' })] })],
    [
      'range turn token missing',
      envelope({ turnRanges: [{ turn: 0, start: 0, end: 1, completed: true }] }),
    ],
    [
      'range turn token empty',
      envelope({ turnRanges: [{ turn: 0, start: 0, end: 1, completed: true, turnId: '' }] }),
    ],
    [
      'late detached record from an earlier turn lands in a later window',
      envelope({
        records: [record(), record({ seq: 2, turnId: 'turn-0-token' })],
        turnRanges: [
          { turn: 0, start: 0, end: 1, completed: true, turnId: 'turn-0-token' },
          { turn: 1, start: 1, end: 2, completed: true, turnId: 'turn-1-token' },
        ],
      }),
    ],
  ];
  for (const [name, value] of failures) {
    const derived = deriveLedgerCommandEvidence(value);
    assert.ok('failure' in derived, name);
    assert.ok(typeof (derived as { failure: string }).failure === 'string', name);
  }
});
