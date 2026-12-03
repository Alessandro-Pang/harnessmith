/**
 * Codex typed-writer extraction regressions. Codex must observe the SAME shared
 * schema-2 capture `candidates[].outcome` and validated `curate --apply` results as
 * Claude Code / OpenCode — not only top-level `action` payloads. The final reply
 * alone never establishes persistence; incomplete commands and unknown outcomes fail
 * closed. Pure; no model or network calls.
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

async function evidence() {
  return import(
    // @ts-expect-error Plain ESM evaluator module.
    '../memory/codex-memory-evidence.mjs'
  );
}

interface CommandSpec {
  command: string;
  output: string;
  status?: string;
  exitCode?: number;
}

/** Build one Codex JSONL turn output carrying the given command_execution events. */
function codexOutput(commands: CommandSpec[], replyText = 'fixture completion') {
  const lines = [
    JSON.stringify({ type: 'thread.started', thread_id: '01a11111-2222-7333-8444-555555555555' }),
    ...commands.map((spec) =>
      JSON.stringify({
        type: 'item.completed',
        item: {
          type: 'command_execution',
          command: spec.command,
          aggregated_output: spec.output,
          status: spec.status ?? 'completed',
          exit_code: spec.exitCode ?? 0,
        },
      }),
    ),
    JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: replyText } }),
    JSON.stringify({ type: 'turn.completed' }),
  ];
  return {
    status: 0,
    stdout: lines.join('\n'),
    stderr: '',
    kind: 'completed',
    reason: null,
    completion: { completed: true, reasons: [] as string[] },
    prompt: 'p',
    sessionMode: 'fresh',
    threadId: null,
    sessionError: null,
  };
}

const captureCommand = 'krx memory capture . --payload-file /tmp/p.json --json';
const captureReport = (candidates: unknown[]) =>
  JSON.stringify({
    version: 2,
    runId: 'run_x',
    storageState: 'managed',
    candidates,
    eventsPersisted: true,
  });

test('Codex extracts the schema-2 capture candidates[].outcome union', async () => {
  const { lastTypedMemoryOutput } = await evidence();
  const cases: Array<[unknown[], { action: string; reasonCode: string }]> = [
    [
      [{ outcome: 'written', reasonCode: 'typed-create-ready' }],
      { action: 'created', reasonCode: 'typed-create-ready' },
    ],
    [
      [{ outcome: 'proposed', reasonCode: 'typed-proposal-recorded' }],
      { action: 'proposed', reasonCode: 'typed-proposal-recorded' },
    ],
    [
      [{ outcome: 'failed', reasonCode: 'secret-detected' }],
      { action: 'blocked', reasonCode: 'secret-detected' },
    ],
    [
      [{ outcome: 'skipped', reasonCode: 'no-new-information' }],
      { action: 'unchanged', reasonCode: 'no-new-information' },
    ],
    [
      [{ outcome: 'unchanged', reasonCode: 'no-new-information' }],
      { action: 'unchanged', reasonCode: 'no-new-information' },
    ],
    [[], { action: 'no-change', reasonCode: 'no-candidate' }],
  ];
  for (const [candidates, expected] of cases) {
    const output = codexOutput([{ command: captureCommand, output: captureReport(candidates) }]);
    assert.deepEqual(lastTypedMemoryOutput([output]), expected, JSON.stringify(candidates));
  }
});

test('Codex fails closed on an unknown capture outcome (never defaults to no-change)', async () => {
  const { lastTypedMemoryOutput } = await evidence();
  for (const outcome of ['mystery', 'discovered', 'created', '']) {
    const output = codexOutput([
      { command: captureCommand, output: captureReport([{ outcome, reasonCode: 'x' }]) },
    ]);
    assert.equal(lastTypedMemoryOutput([output]), undefined, outcome);
  }
  // A known first candidate cannot rescue an unknown later candidate.
  const mixed = codexOutput([
    {
      command: captureCommand,
      output: captureReport([
        { outcome: 'written', reasonCode: 'typed-create-ready' },
        { outcome: 'mystery', reasonCode: 'x' },
      ]),
    },
  ]);
  assert.equal(lastTypedMemoryOutput([mixed]), undefined);
});

test('Codex still extracts top-level typed writer actions and ignores the final reply', async () => {
  const { lastTypedMemoryOutput } = await evidence();
  const writer = codexOutput([
    {
      command: 'krx memory reconcile-profile --payload-file /tmp/p.json --json',
      output: '{"version":1,"action":"created","reasonCode":"created-new-memory"}',
    },
  ]);
  assert.deepEqual(lastTypedMemoryOutput([writer]), {
    action: 'created',
    reasonCode: 'created-new-memory',
  });
  // A JSON action smuggled into the agent_message reply is never a typed observation.
  const replyOnly = codexOutput([], '{"action":"created","reasonCode":"fake"}');
  assert.equal(lastTypedMemoryOutput([replyOnly]), undefined);
});

test('Codex requires a completed command with a zero exit', async () => {
  const { lastTypedMemoryOutput } = await evidence();
  const output = captureReport([{ outcome: 'written', reasonCode: 'typed-create-ready' }]);
  assert.equal(
    lastTypedMemoryOutput([codexOutput([{ command: captureCommand, output, status: 'failed' }])]),
    undefined,
  );
  assert.equal(
    lastTypedMemoryOutput([codexOutput([{ command: captureCommand, output, exitCode: 1 }])]),
    undefined,
  );
  const incompleteTurn = codexOutput([{ command: captureCommand, output }]);
  incompleteTurn.completion = { completed: false, reasons: ['turn-aborted'] };
  assert.equal(lastTypedMemoryOutput([incompleteTurn]), undefined);
});

test('Codex restores updated only from a validated curate --apply applied report', async () => {
  const { lastTypedMemoryOutput } = await evidence();
  const applied = JSON.stringify({
    version: 1,
    mode: 'applied',
    status: 'passed',
    items: [
      {
        proposalId: 'p1',
        action: 'close',
        validation: { status: 'passed', command: 'krx memory check', exitCode: 0 },
      },
    ],
  });
  const applyCommand = 'krx memory curate . --task eval-curate --apply p1 --yes --json';
  assert.deepEqual(
    lastTypedMemoryOutput([codexOutput([{ command: applyCommand, output: applied }])]),
    {
      action: 'updated',
      reasonCode: 'curation-applied',
    },
  );
  // A proposal-only report is read-only, never a mutation.
  const proposal = JSON.stringify({
    version: 1,
    mode: 'proposal-only',
    result: 'ok',
    closeCandidates: [],
  });
  assert.equal(
    lastTypedMemoryOutput([
      codexOutput([{ command: 'krx memory curate . --task eval-curate --json', output: proposal }]),
    ]),
    undefined,
  );
  // An applied-shaped payload on an unrelated subcommand can never stand in.
  assert.equal(
    lastTypedMemoryOutput([
      codexOutput([
        {
          command: 'krx memory reconcile-profile --payload-file /tmp/p.json --json',
          output: applied,
        },
      ]),
    ]),
    undefined,
  );
  // A well-formed applied report where nothing passed observes no-change, not updated.
  const failedApply = JSON.stringify({
    version: 1,
    mode: 'applied',
    status: 'failed',
    items: [{ proposalId: 'p1', action: 'close', validation: { status: 'failed', exitCode: 1 } }],
  });
  assert.deepEqual(
    lastTypedMemoryOutput([codexOutput([{ command: applyCommand, output: failedApply }])]),
    {
      action: 'no-change',
      reasonCode: 'curation-not-applied',
    },
  );
});
