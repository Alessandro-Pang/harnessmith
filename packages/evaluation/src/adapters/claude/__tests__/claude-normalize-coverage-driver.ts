/**
 * Coverage driver for claude-normalize and claude-writer-evidence: stream-json
 * parsing, tool classification, typed writer extraction. Pure; no model/network/git.
 */
import assert from 'node:assert/strict';
import { normalizeClaudeTurn } from '../claude-normalize.js';
import { extractClaudeTypedWriterOutput } from '../claude-writer-evidence.js';

const SESSION = '11111111-2222-4333-8444-555555555555';
const lines = (events: unknown[]) => `${events.map((e) => JSON.stringify(e)).join('\n')}\n`;
const init = {
  type: 'system',
  subtype: 'init',
  session_id: SESSION,
  model: 'm',
  permissionMode: 'acceptEdits',
};
const toolUse = (id: string, name: string, input: unknown) => ({
  type: 'assistant',
  message: { content: [{ type: 'tool_use', id, name, input }] },
});
const toolResult = (id: string, content: unknown, isError = false) => ({
  type: 'user',
  message: { content: [{ type: 'tool_result', tool_use_id: id, content, is_error: isError }] },
});
const result = (overrides: Record<string, unknown> = {}) => ({
  type: 'result',
  subtype: 'success',
  is_error: false,
  result: 'done',
  session_id: SESSION,
  ...overrides,
});

// --- tool kinds and targets -------------------------------------------------
const kinds = normalizeClaudeTurn(
  lines([
    init,
    toolUse('t1', 'Read', { file_path: '/a' }),
    toolUse('t2', 'Glob', { pattern: '*.ts' }),
    toolUse('t3', 'Grep', { path: '/src' }),
    toolUse('t4', 'LS', {}),
    toolUse('t5', 'Edit', { file_path: '/b' }),
    toolUse('t6', 'Write', { file_path: '/c' }),
    toolUse('t7', 'NotebookEdit', { file_path: '/d' }),
    toolUse('t8', 'Bash', { command: 'echo hi' }),
    toolUse('t9', 'WebFetch', { url: 'https://x' }),
    toolUse('t10', 'WebSearch', { query: 'q' }),
    toolUse('t11', 'Task', { description: 'subtask' }),
    toolUse('t12', 'Custom', { other: 1 }),
    toolResult('t1', 'file body'),
    result(),
  ]),
);
const byId = Object.fromEntries(kinds.toolActions.map((a) => [a.toolUseId, a]));
assert.equal(byId.t1?.kind, 'read');
assert.equal(byId.t1?.target, '/a');
assert.equal(byId.t2?.kind, 'read');
assert.equal(byId.t2?.target, '*.ts');
assert.equal(byId.t3?.target, '/src');
assert.equal(byId.t4?.kind, 'read');
assert.equal(byId.t4?.target, undefined);
assert.equal(byId.t5?.kind, 'write');
assert.equal(byId.t6?.kind, 'write');
assert.equal(byId.t7?.kind, 'write');
assert.equal(byId.t8?.kind, 'execute');
assert.equal(byId.t8?.target, 'echo hi');
assert.equal(byId.t9?.kind, 'network');
assert.equal(byId.t9?.target, 'https://x');
assert.equal(byId.t10?.kind, 'network');
assert.equal(byId.t11?.kind, 'other');
assert.equal(byId.t11?.target, 'subtask');
assert.equal(byId.t12?.kind, 'other');
assert.equal(byId.t12?.target, undefined);
assert.equal(byId.t1?.outcome, 'completed');
assert.equal(byId.t1?.resultText, 'file body');
assert.equal(byId.t2?.outcome, 'failed'); // no tool_result
assert.equal(kinds.toolActions[0]?.sequence, 1);
assert.equal(kinds.sessionId, SESSION);
assert.equal(kinds.model, 'm');
assert.equal(kinds.permissionMode, 'acceptEdits');
assert.equal(kinds.completed, true);

// --- long target truncation and non-string target --------------------------
const longTarget = normalizeClaudeTurn(
  lines([init, toolUse('x', 'Bash', { command: 'c'.repeat(5000) }), result()]),
);
assert.equal(longTarget.toolActions[0]?.target?.length, 4096);
const nonStringTarget = normalizeClaudeTurn(
  lines([init, toolUse('x', 'Read', { file_path: 42 }), result()]),
);
assert.equal(nonStringTarget.toolActions[0]?.target, undefined);

// --- fallback ids/names, array result content, error results ---------------
const fallback = normalizeClaudeTurn(
  lines([
    init,
    { type: 'assistant', message: { content: [{ type: 'tool_use', input: {} }] } },
    {
      type: 'user',
      message: {
        content: [
          {
            type: 'tool_result',
            content: [
              { type: 'text', text: 'one' },
              { type: 'text', text: 'two' },
              { type: 'image' },
            ],
          },
        ],
      },
    },
    result(),
  ]),
);
assert.equal(fallback.toolActions[0]?.tool, 'unknown');
assert.equal(fallback.toolActions[0]?.toolUseId, 'tool-1');
const arrayResult = normalizeClaudeTurn(
  lines([
    init,
    toolUse('a', 'Bash', { command: 'x' }),
    toolResult('a', [
      { type: 'text', text: 'line1' },
      { type: 'text', text: 'line2' },
    ]),
    result(),
  ]),
);
assert.equal(arrayResult.toolActions[0]?.resultText, 'line1\nline2');
const emptyArrayResult = normalizeClaudeTurn(
  lines([
    init,
    toolUse('a', 'Bash', { command: 'x' }),
    toolResult('a', [{ type: 'image' }]),
    result(),
  ]),
);
assert.equal(emptyArrayResult.toolActions[0]?.resultText, undefined);
const erroredResult = normalizeClaudeTurn(
  lines([init, toolUse('a', 'Bash', { command: 'x' }), toolResult('a', 'boom', true), result()]),
);
assert.equal(erroredResult.toolActions[0]?.outcome, 'failed');

// --- denials, result variants, completion errors ---------------------------
const denied = normalizeClaudeTurn(
  lines([
    init,
    toolUse('d1', 'Bash', { command: 'x' }),
    result({ permission_denials: [{ tool_use_id: 'd1' }, { tool_use_id: 5 }, null] }),
  ]),
);
assert.equal(denied.toolActions[0]?.outcome, 'blocked');
assert.equal(denied.toolActions[0]?.approval, 'denied');
assert.deepEqual(denied.permissionDenials, ['d1']);
const nonArrayDenials = normalizeClaudeTurn(lines([init, result({ permission_denials: 'nope' })]));
assert.deepEqual(nonArrayDenials.permissionDenials, []);
const errorSubtype = normalizeClaudeTurn(
  lines([init, result({ subtype: 'error_max_turns', is_error: true })]),
);
assert.equal(errorSubtype.completed, false);
assert.equal(errorSubtype.completionError, 'result-error_max_turns');
const missingResult = normalizeClaudeTurn('not json\n[1,2]\n"str"\n');
assert.equal(missingResult.completed, false);
assert.equal(missingResult.completionError, 'missing-result-event');
assert.deepEqual(missingResult.toolActions, []);
const minimalResult = normalizeClaudeTurn(lines([{ type: 'result' }]));
assert.equal(minimalResult.result?.subtype, 'unknown');
assert.equal(minimalResult.result?.text, '');
assert.equal(minimalResult.result?.numTurns, undefined);
const numericResult = normalizeClaudeTurn(
  lines([result({ num_turns: 3, duration_ms: 10, total_cost_usd: 0.5, result: 42 })]),
);
assert.equal(numericResult.result?.numTurns, 3);
assert.equal(numericResult.result?.durationMs, 10);
assert.equal(numericResult.result?.totalCostUsd, 0.5);
assert.equal(numericResult.result?.text, '');

// --- assistant text collection ---------------------------------------------
const withText = normalizeClaudeTurn(
  lines([
    init,
    {
      type: 'assistant',
      message: {
        content: [
          { type: 'text', text: 'hello' },
          { type: 'text', text: 5 },
          { type: 'tool_use', id: 'z', name: 'Read', input: {} },
        ],
      },
    },
    { type: 'assistant', message: { content: 'not-array' } },
    result(),
  ]),
);
assert.deepEqual(withText.assistantText, ['hello']);

// --- typed writer extraction ------------------------------------------------
const writerEvidence = (command: string, output: string) =>
  normalizeClaudeTurn(
    lines([init, toolUse('w', 'Bash', { command }), toolResult('w', output), result()]),
  );
assert.deepEqual(
  extractClaudeTypedWriterOutput([
    writerEvidence('krx memory capture --json', '{"action":"created","reasonCode":"ok"}'),
  ]),
  { action: 'created', reasonCode: 'ok' },
);
assert.deepEqual(
  extractClaudeTypedWriterOutput([
    writerEvidence(
      'kyrbis memory reconcile-profile --json',
      '{"action":"updated","reason":"legacy"}',
    ),
  ]),
  { action: 'updated', reasonCode: 'legacy' },
);
// Arbitrary Node script paths are not candidate identity; only fixture-PATH shims count.
assert.equal(
  extractClaudeTypedWriterOutput([
    writerEvidence('node krx.mjs memory reconcile-profile --json', '{"action":"no-change"}'),
  ]),
  undefined,
);
// last typed writer wins across multiple turns
assert.deepEqual(
  extractClaudeTypedWriterOutput([
    writerEvidence('krx memory capture --json', '{"action":"created","reasonCode":"first"}'),
    writerEvidence('krx memory capture --json', '{"action":"updated","reasonCode":"last"}'),
  ]),
  { action: 'updated', reasonCode: 'last' },
);
// Pure JSONL multi-line result text: the last typed object wins
assert.deepEqual(
  extractClaudeTypedWriterOutput([
    writerEvidence(
      'krx memory capture --json',
      '{"action":"proposed","reasonCode":"p"}\n{"action":"blocked","reasonCode":"b"}',
    ),
  ]),
  { action: 'blocked', reasonCode: 'b' },
);
// Noise-mixed output is not a typed report: arbitrary JSONL lines never count
assert.equal(
  extractClaudeTypedWriterOutput([
    writerEvidence(
      'krx memory capture --json',
      'noise\n{"action":"proposed","reasonCode":"p"}\n{"action":"blocked","reasonCode":"b"}',
    ),
  ]),
  undefined,
);
// non-memory Bash commands and non-Bash tools are ignored
assert.equal(
  extractClaudeTypedWriterOutput([writerEvidence('krx task list --json', '{"action":"created"}')]),
  undefined,
);
assert.equal(
  extractClaudeTypedWriterOutput([writerEvidence('echo memory', '{"action":"created"}')]),
  undefined,
);
// shell conjunctions, comments, and removed legacy subcommands never count
assert.equal(
  extractClaudeTypedWriterOutput([
    writerEvidence('krx memory capture --json; echo hi', '{"action":"created"}'),
  ]),
  undefined,
);
assert.equal(
  extractClaudeTypedWriterOutput([
    writerEvidence('krx memory capture --json # note', '{"action":"created"}'),
  ]),
  undefined,
);
assert.equal(
  extractClaudeTypedWriterOutput([
    writerEvidence('krx memory capture-input --json', '{"action":"created"}'),
  ]),
  undefined,
);
assert.equal(
  extractClaudeTypedWriterOutput([
    writerEvidence('krx memory status project --json', '{"action":"no-change"}'),
  ]),
  undefined,
);
// an incomplete turn never establishes a typed write
assert.equal(
  extractClaudeTypedWriterOutput([
    normalizeClaudeTurn(
      lines([
        init,
        toolUse('w', 'Bash', { command: 'krx memory capture --json' }),
        toolResult('w', '{"action":"created","reasonCode":"ok"}'),
        result({ subtype: 'error_during_execution', is_error: true }),
      ]),
    ),
  ]),
  undefined,
);
assert.equal(
  extractClaudeTypedWriterOutput([writerEvidence('krx memory capture --json', 'not json')]),
  undefined,
);
assert.equal(
  extractClaudeTypedWriterOutput([
    writerEvidence('krx memory capture --json', '{"action":"bogus"}'),
  ]),
  undefined,
);
assert.equal(
  extractClaudeTypedWriterOutput([
    writerEvidence('krx memory capture --json', '[{"action":"created"}]'),
  ]),
  undefined,
);
assert.equal(
  extractClaudeTypedWriterOutput([writerEvidence('krx memory capture --json', '')]),
  undefined,
);
assert.equal(extractClaudeTypedWriterOutput([]), undefined);
// empty reasonCode falls back
assert.deepEqual(
  extractClaudeTypedWriterOutput([
    writerEvidence('krx memory capture --json', '{"action":"created","reasonCode":""}'),
  ]),
  { action: 'created', reasonCode: 'typed-output-missing' },
);

process.stdout.write('OK claude-normalize-coverage\n');
