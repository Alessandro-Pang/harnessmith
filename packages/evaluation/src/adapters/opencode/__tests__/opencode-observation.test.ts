import assert from 'node:assert/strict';
import { test } from 'vitest';
import type { HostProcessCapture } from '../../../runner/host-process.js';
import { evaluateOpenCodeTurnCompletion } from '../scenario/opencode-completion.js';
import {
  normalizeOpenCodeStdout,
  openCodeSharedEvents,
  parseOpenCodeJsonl,
  sharedJsonEvents,
} from '../scenario/opencode-events.mjs';
import { runSemanticReview } from '../scenario/opencode-judge.js';
import { completedCapture, OPENCODE_SESSION, opencodeJsonl } from './opencode-test-helpers.js';

function rawEvents(events: Array<Record<string, unknown>>): string {
  return `${events.map((event) => JSON.stringify(event)).join('\n')}\n`;
}

test('normalization keeps event order and the real shell + nested metadata exit shape', () => {
  const stdout = rawEvents([
    {
      type: 'tool_use',
      sessionID: OPENCODE_SESSION,
      part: {
        type: 'tool',
        tool: 'bash',
        callID: 'c1',
        state: {
          status: 'completed',
          input: { command: 'krx memory status project --json' },
          output: '{"storageState":"managed"}',
          metadata: { metadata: { exit: 0 } },
        },
      },
    },
    {
      type: 'tool_use',
      sessionID: OPENCODE_SESSION,
      part: {
        type: 'tool',
        tool: 'edit',
        callID: 'c2',
        state: { status: 'completed', input: { filePath: 'docs/a.md' } },
      },
    },
    {
      type: 'tool_use',
      sessionID: OPENCODE_SESSION,
      part: {
        type: 'tool',
        tool: 'webfetch',
        callID: 'c3',
        state: { status: 'completed', input: { url: 'https://example.test' } },
      },
    },
    { type: 'text', sessionID: OPENCODE_SESSION, part: { type: 'text', text: 'done' } },
    { type: 'step_finish', sessionID: OPENCODE_SESSION },
  ]);
  const normalized = normalizeOpenCodeStdout(stdout);
  const events = sharedJsonEvents(normalized.stdout);
  assert.deepEqual(
    events.map((event) =>
      event.type === 'item.completed' ? `item:${event.item?.type}` : event.type,
    ),
    [
      'thread.started',
      'item:command_execution',
      'item:file_change',
      'item:network_request',
      'item:agent_message',
      'turn.completed',
    ],
  );
  assert.equal(events[0]?.thread_id, OPENCODE_SESSION);
  const command = events[1]?.item;
  assert.equal(command?.command, 'krx memory status project --json');
  assert.equal(command?.exit_code, 0, 'nested metadata.metadata.exit must be observed');
  assert.equal(command?.status, 'completed');
  assert.deepEqual(events[2]?.item?.changes, [{ path: 'docs/a.md', kind: 'update' }]);
  assert.equal(normalized.sessionId, OPENCODE_SESSION);
  assert.equal(normalized.evidence.completed, true);
  assert.equal(normalized.malformedCount, 0);
});

test('missing exit metadata stays null and never fabricates completion', () => {
  const stdout = opencodeJsonl({
    sessionId: OPENCODE_SESSION,
    command: 'krx memory status project --json',
    omitCommandExit: true,
  });
  const events = sharedJsonEvents(normalizeOpenCodeStdout(stdout).stdout);
  const command = events.find((event) => event.item?.type === 'command_execution')?.item;
  assert.equal(command?.exit_code, null);
  assert.equal(command?.status, 'completed');
});

test('a drifting session id emits turn.failed and malformed lines are counted, never hidden', () => {
  const stdout = `not json\n${rawEvents([
    { type: 'step_start', sessionID: OPENCODE_SESSION },
    { type: 'text', sessionID: 'ses_drifted', part: { type: 'text', text: 'hi' } },
    { type: 'step_finish', sessionID: OPENCODE_SESSION },
  ])}`;
  const normalized = normalizeOpenCodeStdout(stdout);
  assert.equal(normalized.malformedCount, 1);
  assert.equal(normalized.malformed[0]?.lineNumber, 1);
  assert.match(normalized.malformed[0]?.sha256 ?? '', /^[a-f0-9]{64}$/u);
  const events = sharedJsonEvents(normalized.stdout);
  assert.ok(events.some((event) => event.type === 'turn.failed'));
  const completion = evaluateOpenCodeTurnCompletion({
    status: 0,
    stdout: normalized.stdout,
    malformedCount: normalized.malformedCount,
  });
  assert.equal(completion.completed, false);
  assert.equal(completion.malformedCount, 1);
});

test('completion requires turn.completed and an agent message for user turns only', () => {
  const signalOnly = normalizeOpenCodeStdout(
    opencodeJsonl({ sessionId: OPENCODE_SESSION, finish: true }),
  ).stdout;
  const userTurn = evaluateOpenCodeTurnCompletion({ status: 0, stdout: signalOnly });
  assert.equal(userTurn.completed, false, 'missing agent_message for a user turn');
  const hostSignal = evaluateOpenCodeTurnCompletion(
    { status: 0, stdout: signalOnly },
    { requireAgentCompletion: false },
  );
  assert.equal(hostSignal.completed, true);
  const withText = normalizeOpenCodeStdout(
    opencodeJsonl({ sessionId: OPENCODE_SESSION, text: 'done' }),
  ).stdout;
  assert.equal(evaluateOpenCodeTurnCompletion({ status: 0, stdout: withText }).completed, true);
  const network = normalizeOpenCodeStdout(
    opencodeJsonl({ sessionId: OPENCODE_SESSION, error: 'ECONNRESET upstream' }),
  ).stdout;
  const networkCompletion = evaluateOpenCodeTurnCompletion({ status: 0, stdout: network });
  assert.equal(networkCompletion.completed, false);
  assert.equal(networkCompletion.transportFailure, true);
  const plainError = normalizeOpenCodeStdout(
    opencodeJsonl({ sessionId: OPENCODE_SESSION, error: 'boom' }),
  ).stdout;
  assert.equal(
    evaluateOpenCodeTurnCompletion({ status: 0, stdout: plainError }).transportFailure,
    false,
  );
});

test('parseOpenCodeJsonl bounds malformed diagnostics and keeps valid events', () => {
  const parsed = parseOpenCodeJsonl('garbage\n{"type":"step_finish"}\n\n');
  assert.equal(parsed.events.length, 1);
  assert.equal(parsed.malformedCount, 1);
  assert.equal(parsed.malformedExceeded, false);
  assert.deepEqual(openCodeSharedEvents([]).events, []);
});

test('session planning stays fresh/resumed and forced-compaction overrides fail explicitly', async () => {
  const { createHostObservation } = await import(
    // @ts-expect-error Plain ESM evaluator module.
    '../scenario/opencode-host-observation.mjs'
  );
  const observation = createHostObservation(
    {
      repo: '/fixture/repo',
      scenarioId: 'memory-autopilot-phase-only',
      nodeBin: process.execPath,
      model: 'anthropic/claude-sonnet-4-6',
      host: 'opencode',
      home: '/fixture/home',
      commonEnv: {},
      configHomePath: () => '/fixture/home/.config',
      scenarioSignal: new AbortController().signal,
      maxOutputBytes: 1024,
      memory: '/fixture/memory',
      personal: '/fixture/personal',
    },
    { envOverrides: {}, hostVersion: '2.3.2', modelVersion: 'unspecified' },
  );
  const fresh = observation.hostCommand(null, true);
  assert.ok(!fresh.args.includes('--session'), 'the first planned turn starts a fresh session');
  const resumed = observation.hostCommand(OPENCODE_SESSION, true);
  assert.equal(
    resumed.args[resumed.args.indexOf('--session') + 1],
    OPENCODE_SESSION,
    'follow-up turns resume the observed session id',
  );
  // OpenCode exposes no input-token usage or runtime config overrides: the
  // forced-compaction instrumentation must fail explicitly, never silently skip.
  assert.throws(
    () => observation.hostCommand(OPENCODE_SESSION, true, ['model_context_window=1024']),
    /forced-compaction instrumentation is Codex-only/u,
  );
  assert.equal(
    observation.parseHostThreadId(
      normalizeOpenCodeStdout(opencodeJsonl({ sessionId: OPENCODE_SESSION })).stdout,
    ),
    OPENCODE_SESSION,
  );
  assert.throws(() => observation.parseHostThreadId(''), /session id/u);
});

test('the judge binding normalizes OpenCode JSONL for the shared strict validation', async () => {
  const judgeJson = JSON.stringify({
    decisions: [
      {
        criterionId: 'pass-1',
        status: 'passed',
        evidence: [{ ref: 'transcript', excerpt: 'hello' }],
        rationale: 'bounded evidence supports the criterion',
      },
    ],
  });
  const capture: HostProcessCapture = completedCapture(
    opencodeJsonl({ sessionId: OPENCODE_SESSION, text: judgeJson }),
  );
  const result = await runSemanticReview({
    criteria: [
      { criterionId: 'pass-1', criterion: 'criterion', task: 'task', evidenceRefs: ['transcript'] },
    ],
    evidence: [{ ref: 'transcript', content: 'hello world' }],
    workspace: process.cwd(),
    model: 'anthropic/claude-sonnet-4-6',
    runProcess: async () => capture,
  });
  assert.equal(result.outcome, 'passed');
  assert.equal(result.transport, 'completed');
  assert.deepEqual(result.errors, []);
  assert.equal(result.decisions[0]?.criterionId, 'pass-1');
});
