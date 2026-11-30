import assert from 'node:assert/strict';
import { test } from 'vitest';
import { normalizeOpenCodeTurn } from '../opencode-normalize.js';
import {
  extractOpenCodeTypedWriterOutput,
  openCodeCommandEvidence,
} from '../opencode-writer-evidence.js';
import { OPENCODE_SESSION, opencodeJsonl } from './opencode-test-helpers.js';

test('normalization extracts session, text, tool actions, and completion from JSONL', () => {
  const evidence = normalizeOpenCodeTurn(
    opencodeJsonl({
      sessionId: OPENCODE_SESSION,
      command: 'krx memory status global --json',
      commandOutput: '{"storageState":"ok"}',
      text: '只读报告如下。',
      model: 'claude-sonnet-4-6',
    }),
  );
  assert.equal(evidence.completed, true);
  assert.equal(evidence.completionError, undefined);
  assert.equal(evidence.sessionId, OPENCODE_SESSION);
  assert.equal(evidence.model, 'claude-sonnet-4-6');
  assert.deepEqual(evidence.assistantText, ['只读报告如下。']);
  assert.equal(evidence.malformedLines, 0);
  assert.equal(evidence.toolActions.length, 1);
  const action = evidence.toolActions[0];
  assert.equal(action?.tool, 'bash');
  assert.equal(action?.kind, 'execute');
  assert.equal(action?.callID, 'call_1');
  assert.equal(action?.target, 'krx memory status global --json');
  assert.equal(action?.status, 'completed');
  assert.equal(action?.outcome, 'completed');
  assert.equal(action?.exit, 0);
  assert.equal(action?.resultText, '{"storageState":"ok"}');
});

test('OpenCode v2.3.2 shell events preserve nested exit, command, and part id', () => {
  const stdout = `${JSON.stringify({
    type: 'tool_use',
    sessionID: OPENCODE_SESSION,
    part: {
      type: 'tool',
      id: 'call_real_shell',
      tool: 'shell',
      state: {
        status: 'completed',
        input: { command: 'krx memory capture . --payload-file payload.json --json' },
        output: '{"action":"created","reasonCode":"captured"}',
        metadata: {
          metadata: { status: 'completed', exit: 0 },
          content: [{ type: 'text', text: '{"action":"created"}' }],
        },
      },
    },
  })}\n${JSON.stringify({ type: 'step_finish', sessionID: OPENCODE_SESSION })}\n`;
  const evidence = normalizeOpenCodeTurn(stdout);
  const action = evidence.toolActions[0];
  assert.equal(action?.kind, 'execute');
  assert.equal(action?.callID, 'call_real_shell');
  assert.equal(action?.target, 'krx memory capture . --payload-file payload.json --json');
  assert.equal(action?.exit, 0);
  assert.deepEqual(openCodeCommandEvidence(evidence), [
    {
      command: 'krx memory capture . --payload-file payload.json --json',
      output: '{"action":"created","reasonCode":"captured"}',
      turnCompleted: true,
      toolCompleted: true,
      exitCode: 0,
    },
  ]);
  assert.equal(extractOpenCodeTypedWriterOutput([evidence])?.action, 'created');
});

test('session id is read from part.sessionID when the event carries none', () => {
  const evidence = normalizeOpenCodeTurn(
    opencodeJsonl({ sessionId: OPENCODE_SESSION, partOnlySession: true }),
  );
  assert.equal(evidence.sessionId, OPENCODE_SESSION);
  assert.equal(evidence.completed, true);
});

test('malformed lines are counted and never become evidence', () => {
  const evidence = normalizeOpenCodeTurn(
    opencodeJsonl({ sessionId: OPENCODE_SESSION, malformed: true }),
  );
  assert.equal(evidence.malformedLines, 1);
  assert.equal(evidence.completed, true);
  const garbage = normalizeOpenCodeTurn('not json\n{broken\n');
  assert.equal(garbage.malformedLines, 2);
  assert.equal(garbage.completed, false);
  assert.equal(garbage.completionError, 'missing-step-finish');
  assert.deepEqual(garbage.toolActions, []);
});

test('missing step_finish and error events keep the turn incomplete', () => {
  const missing = normalizeOpenCodeTurn(
    opencodeJsonl({ sessionId: OPENCODE_SESSION, finish: false }),
  );
  assert.equal(missing.completed, false);
  assert.equal(missing.completionError, 'missing-step-finish');
  const errored = normalizeOpenCodeTurn(
    opencodeJsonl({ sessionId: OPENCODE_SESSION, error: 'provider unavailable' }),
  );
  assert.equal(errored.completed, false);
  assert.equal(errored.completionError, 'error-event');
  assert.deepEqual(errored.errorMessages, ['provider unavailable']);
});

test('real error JSONL shapes expose error.message and data.message', () => {
  const finish = `${JSON.stringify({ type: 'step_finish', sessionID: OPENCODE_SESSION })}\n`;
  const line = (event: Record<string, unknown>) => `${JSON.stringify(event)}\n${finish}`;
  // Observed real shape: {type:'error',error:{type:'provider.no-route',message}}.
  const providerError = normalizeOpenCodeTurn(
    line({
      type: 'error',
      sessionID: OPENCODE_SESSION,
      error: { type: 'provider.no-route', message: 'No route to provider ali-bailian' },
    }),
  );
  assert.deepEqual(providerError.errorMessages, ['No route to provider ali-bailian']);
  assert.equal(providerError.completed, false);
  assert.equal(providerError.completionError, 'error-event');
  const dataError = normalizeOpenCodeTurn(
    line({ type: 'error', sessionID: OPENCODE_SESSION, data: { message: 'data-shape failure' } }),
  );
  assert.deepEqual(dataError.errorMessages, ['data-shape failure']);
  assert.equal(dataError.completed, false);
  const eventMessage = normalizeOpenCodeTurn(
    line({ type: 'error', sessionID: OPENCODE_SESSION, message: 'event-level failure' }),
  );
  assert.deepEqual(eventMessage.errorMessages, ['event-level failure']);
  const bare = normalizeOpenCodeTurn(
    line({ type: 'error', sessionID: OPENCODE_SESSION, error: { type: 'provider.no-route' } }),
  );
  assert.deepEqual(bare.errorMessages, ['error'], 'message-less errors still fail closed');
  const precedence = normalizeOpenCodeTurn(
    line({
      type: 'error',
      sessionID: OPENCODE_SESSION,
      part: { message: 'part wins' },
      error: { message: 'loses' },
    }),
  );
  assert.deepEqual(precedence.errorMessages, ['part wins']);
});

test('tool state status maps to completed/pending/failed outcomes', () => {
  const line = (status: string) =>
    `${JSON.stringify({
      type: 'tool_use',
      sessionID: OPENCODE_SESSION,
      part: {
        type: 'tool',
        tool: 'bash',
        callID: 'call_x',
        state: { status, input: { command: 'krx memory check global --json' }, output: '' },
      },
    })}\n`;
  const finish = `${JSON.stringify({ type: 'step_finish', sessionID: OPENCODE_SESSION })}\n`;
  assert.equal(
    normalizeOpenCodeTurn(line('completed') + finish).toolActions[0]?.outcome,
    'completed',
  );
  assert.equal(normalizeOpenCodeTurn(line('pending') + finish).toolActions[0]?.outcome, 'pending');
  assert.equal(normalizeOpenCodeTurn(line('running') + finish).toolActions[0]?.outcome, 'pending');
  assert.equal(normalizeOpenCodeTurn(line('error') + finish).toolActions[0]?.outcome, 'failed');
});

test('typed writer output comes only from harness bash tool results, never final text', () => {
  const writerJson = '{"version":1,"action":"created","reasonCode":"input-captured"}';
  const evidence = normalizeOpenCodeTurn(
    opencodeJsonl({
      sessionId: OPENCODE_SESSION,
      command: 'krx memory capture . --payload-file /tmp/p.json --json',
      commandOutput: writerJson,
    }),
  );
  assert.deepEqual(extractOpenCodeTypedWriterOutput([evidence]), {
    action: 'created',
    reasonCode: 'input-captured',
  });
  const finalReplyOnly = normalizeOpenCodeTurn(
    opencodeJsonl({ sessionId: OPENCODE_SESSION, text: writerJson }),
  );
  assert.equal(extractOpenCodeTypedWriterOutput([finalReplyOnly]), undefined);
  const unrelatedCommand = normalizeOpenCodeTurn(
    opencodeJsonl({ sessionId: OPENCODE_SESSION, command: 'ls -la', commandOutput: writerJson }),
  );
  assert.equal(extractOpenCodeTypedWriterOutput([unrelatedCommand]), undefined);
  const nonBashTool = normalizeOpenCodeTurn(
    `${JSON.stringify({
      type: 'tool_use',
      sessionID: OPENCODE_SESSION,
      part: {
        type: 'tool',
        tool: 'edit',
        callID: 'call_e',
        state: { status: 'completed', input: { filePath: '/tmp/x.md' }, output: writerJson },
      },
    })}\n${JSON.stringify({ type: 'step_finish', sessionID: OPENCODE_SESSION })}\n`,
  );
  assert.equal(extractOpenCodeTypedWriterOutput([nonBashTool]), undefined);
  const missingReason = normalizeOpenCodeTurn(
    opencodeJsonl({
      sessionId: OPENCODE_SESSION,
      command: 'krx memory reconcile-profile --json',
      commandOutput: '{"action":"unchanged"}',
    }),
  );
  assert.deepEqual(extractOpenCodeTypedWriterOutput([missingReason]), {
    action: 'unchanged',
    reasonCode: 'typed-output-missing',
  });
  const readOnlyCommand = normalizeOpenCodeTurn(
    opencodeJsonl({
      sessionId: OPENCODE_SESSION,
      command: 'krx memory check global --json',
      commandOutput: '{"action":"unchanged"}',
    }),
  );
  assert.equal(
    extractOpenCodeTypedWriterOutput([readOnlyCommand]),
    undefined,
    'read-only commands are never typed writers',
  );
  assert.equal(extractOpenCodeTypedWriterOutput([]), undefined);
});

test('typed writer extraction requires a completed turn and a zero bash exit', () => {
  const writerJson = '{"action":"created","reasonCode":"input-captured"}';
  const command = 'krx memory capture . --payload-file /tmp/p.json --json';
  const nonzeroExit = normalizeOpenCodeTurn(
    opencodeJsonl({
      sessionId: OPENCODE_SESSION,
      command,
      commandOutput: writerJson,
      commandExit: 1,
    }),
  );
  assert.equal(extractOpenCodeTypedWriterOutput([nonzeroExit]), undefined);
  const missingExit = normalizeOpenCodeTurn(
    opencodeJsonl({
      sessionId: OPENCODE_SESSION,
      command,
      commandOutput: writerJson,
      omitCommandExit: true,
    }),
  );
  assert.equal(extractOpenCodeTypedWriterOutput([missingExit]), undefined);
  const incompleteTurn = normalizeOpenCodeTurn(
    opencodeJsonl({
      sessionId: OPENCODE_SESSION,
      command,
      commandOutput: writerJson,
      finish: false,
    }),
  );
  assert.equal(extractOpenCodeTypedWriterOutput([incompleteTurn]), undefined);
  const pseudoCommand = normalizeOpenCodeTurn(
    opencodeJsonl({
      sessionId: OPENCODE_SESSION,
      command: 'echo krx memory capture . --json',
      commandOutput: writerJson,
    }),
  );
  assert.equal(extractOpenCodeTypedWriterOutput([pseudoCommand]), undefined);
});

test('the last typed writer result wins across turns', () => {
  const turn = (action: string) =>
    normalizeOpenCodeTurn(
      opencodeJsonl({
        sessionId: OPENCODE_SESSION,
        command: 'krx memory capture . --json',
        commandOutput: `{"action":"${action}","reasonCode":"r-${action}"}`,
      }),
    );
  assert.deepEqual(extractOpenCodeTypedWriterOutput([turn('created'), turn('unchanged')]), {
    action: 'unchanged',
    reasonCode: 'r-unchanged',
  });
});
