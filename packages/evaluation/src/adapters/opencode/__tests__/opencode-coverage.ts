// Direct-execution c8 coverage for OpenCode adapter boundaries; no real model calls.

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { evaluationRegistry } from '../../../suites/registry/eval-suite-registry.js';
import { createOpenCodeAdapter } from '../opencode-adapter.js';
import { createOpenCodeEnvironment, prepareOpenCodeFixtureEnv } from '../opencode-environment.js';
import { normalizeOpenCodeTurn } from '../opencode-normalize.js';
import { classifyOpenCodeAttempt } from '../opencode-outcome.js';
import { probeOpenCodeCli } from '../opencode-probe.js';
import { buildOpenCodeInvocation, runBoundedOpenCodeProcess } from '../opencode-transport.js';
import {
  extractOpenCodeTypedWriterOutput,
  openCodeCommandEvidence,
} from '../opencode-writer-evidence.js';
import { evaluateOpenCodeTurnCompletion } from '../scenario/opencode-completion.js';
import { runOpenCodeJudgeProcess } from '../scenario/opencode-judge.js';

assert.deepEqual(classifyOpenCodeAttempt('passed', false), {
  outcome: 'passed',
  termination: 'completed',
});
assert.equal(classifyOpenCodeAttempt('behavior-failed', false).outcome, 'behavior-failed');
assert.equal(classifyOpenCodeAttempt('infra-inconclusive', false).termination, 'transport-failure');
assert.equal(
  classifyOpenCodeAttempt('evaluator-inconclusive', false).termination,
  'semantic-review-required',
);
assert.equal(classifyOpenCodeAttempt('unknown', false).outcome, 'evaluator-failed');
assert.equal(classifyOpenCodeAttempt('passed', true).outcome, 'evaluator-failed');

assert.equal(
  (
    await probeOpenCodeCli(
      async () => ({ exitCode: 0, stdout: '', stderr: '' }),
      async () => null,
    )
  ).available,
  false,
);
const locate = async () => '/fixture/opencode';
assert.equal(
  (await probeOpenCodeCli(async () => ({ exitCode: 1, stdout: '', stderr: 'missing' }), locate))
    .available,
  false,
);
assert.equal(
  (
    await probeOpenCodeCli(
      async (_executable, args) => ({
        exitCode: 0,
        stdout: args[0] === '--version' ? 'opencode v2.3.2\n' : '',
        stderr: '',
      }),
      locate,
    )
  ).available,
  false,
);
assert.equal(
  (
    await probeOpenCodeCli(
      async (_executable, args) => ({
        exitCode: 0,
        stdout: args[0] === '--version' ? 'opencode v2.3.2\n' : '--standalone --format',
        stderr: '',
      }),
      locate,
    )
  ).available,
  false,
);
assert.equal(
  (
    await probeOpenCodeCli(
      async (_executable, args) => ({
        exitCode: 0,
        stdout:
          args[0] === '--version'
            ? 'opencode v2.3.2\n'
            : '--standalone --format --model --session --archived',
        stderr: '',
      }),
      locate,
    )
  ).available,
  true,
);

const invocation = buildOpenCodeInvocation({
  model: 'ali-bailian/deepseek-v4.1-flash-1017',
  workspace: '/tmp/eval',
  prompt: 'exact prompt',
  sessionId: 'ses_fixture',
});
assert.equal(invocation.args.at(-1), 'exact prompt');
assert.ok(!invocation.args.includes('--auto'));
assert.throws(
  () => buildOpenCodeInvocation({ model: 'm', workspace: 'relative', prompt: 'exact prompt' }),
  /absolute workspace/u,
);
assert.throws(
  () => buildOpenCodeInvocation({ model: '', workspace: '/tmp/eval', prompt: 'exact prompt' }),
  /explicit model/u,
);
assert.throws(
  () => buildOpenCodeInvocation({ model: 'm', workspace: '/tmp/eval', prompt: '' }),
  /exact catalog prompt/u,
);
assert.throws(
  () =>
    buildOpenCodeInvocation({
      model: 'm',
      workspace: '/tmp/eval',
      prompt: 'exact prompt',
      sessionId: 'invalid session',
    }),
  /opaque host identifiers/u,
);

const jsonl = (events: Array<Record<string, unknown>>) =>
  `${events.map((event) => JSON.stringify(event)).join('\n')}\n`;
const tools = ['read', 'edit', 'bash', 'webfetch', 'other'].map((tool, index) => ({
  type: 'tool_use',
  sessionID: 'ses_fixture',
  part: {
    tool,
    callID: `call_${index}`,
    state: {
      status: index === 1 ? 'running' : index === 4 ? 'error' : 'completed',
      input: {
        command: 'krx memory capture . --payload-file payload.json --json',
        filePath: '/tmp/fixture.ts',
        url: 'https://example.test',
        pattern: 'fixture',
      },
      ...(tool === 'bash' ? { metadata: { exit: 0 } } : {}),
      output: tool === 'bash' ? '{"action":"created","reasonCode":"captured"}' : '',
    },
  },
}));
const normalized = normalizeOpenCodeTurn(
  `not-json\n${jsonl([
    ...tools,
    { type: 'text', part: { sessionID: 'ses_fixture', model: 'fixture-model', text: 'done' } },
    { type: 'step_finish', sessionID: 'ses_fixture' },
  ])}`,
);
assert.equal(normalized.completed, true);
assert.equal(normalized.malformedLines, 1);
assert.deepEqual(
  normalized.toolActions.map((action) => action.kind),
  ['read', 'write', 'execute', 'network', 'other'],
);
assert.equal(openCodeCommandEvidence(undefined).length, 0);
assert.equal(openCodeCommandEvidence(normalized).length, 1);
assert.equal(extractOpenCodeTypedWriterOutput([normalized])?.action, 'created');
assert.equal(normalizeOpenCodeTurn('').completionError, 'missing-step-finish');
const completionStdout = [
  JSON.stringify({ type: 'turn.completed' }),
  JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'done' } }),
].join('\n');
assert.equal(
  evaluateOpenCodeTurnCompletion({ status: 0, stdout: completionStdout }).completed,
  true,
);
assert.equal(evaluateOpenCodeTurnCompletion({ status: 0, stdout: '' }).completed, false);
for (const error of [
  { type: 'error', message: 'plain' },
  { type: 'error', error: { message: 'nested' } },
  { type: 'error', data: { message: 'data' } },
  { type: 'error' },
]) {
  assert.equal(normalizeOpenCodeTurn(jsonl([error])).completionError, 'error-event');
}

const root = mkdtempSync(join(process.cwd(), 'node_modules/.cache/opencode-coverage-'));
const providerKeys = [
  'OPENCODE_EVAL_PROVIDER_ID',
  'OPENCODE_EVAL_BASE_URL',
  'OPENCODE_EVAL_API_KEY',
] as const;
const previous = providerKeys.map((key) => process.env[key]);
try {
  for (const key of providerKeys) delete process.env[key];
  const plain = prepareOpenCodeFixtureEnv({
    root,
    repo: join(root, 'repo'),
    model: 'ali-bailian/deepseek-v4.1-flash-1017',
  });
  assert.notEqual(plain.TMPDIR, join(root, 'repo'));
  process.env.OPENCODE_EVAL_PROVIDER_ID = 'ali-bailian';
  process.env.OPENCODE_EVAL_BASE_URL = 'https://example.test/v1';
  process.env.OPENCODE_EVAL_API_KEY = 'synthetic-coverage-key';
  prepareOpenCodeFixtureEnv({
    root,
    repo: join(root, 'repo'),
    model: 'ali-bailian/deepseek-v4.1-flash-1017',
  });
  const child = createOpenCodeEnvironment(
    { ...plain, OPENCODE_EVAL_PROVIDER_ENV: 'OPENCODE_EVAL_API_KEY' },
    process.env,
  );
  assert.equal(child.OPENAI_COMPATIBLE_API_KEY, 'synthetic-coverage-key');
  assert.equal(child.OPENCODE_EVAL_API_KEY, undefined);
  assert.equal(child.OPENCODE_CONFIG, undefined);
  const completed = await runBoundedOpenCodeProcess({
    invocation: {
      executable: process.execPath,
      args: ['-e', "process.stdout.write('ok')"],
      cwd: root,
      env: plain,
    },
    prompt: 'fixture prompt',
    signal: new AbortController().signal,
    maxOutputBytes: 1024,
  });
  assert.deepEqual(completed, { kind: 'completed', exitCode: 0, stdout: 'ok', stderr: '' });
  const judged = await runOpenCodeJudgeProcess({
    invocation: {
      executable: process.execPath,
      args: ['-e', "process.stdout.write(process.argv[1] ?? '')"],
      cwd: root,
      env: plain,
    },
    prompt: 'fixture judge prompt',
    signal: new AbortController().signal,
    maxOutputBytes: 1024,
  });
  assert.deepEqual(judged, {
    kind: 'completed',
    exitCode: 0,
    stdout: 'fixture judge prompt',
    stderr: '',
  });
  assert.throws(
    () =>
      runOpenCodeJudgeProcess({
        invocation: { executable: process.execPath, args: [], cwd: root, env: plain },
        prompt: '',
        signal: new AbortController().signal,
        maxOutputBytes: 1024,
      }),
    /exact shared judge prompt/u,
  );
} finally {
  providerKeys.forEach((key, index) => {
    const value = previous[index];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  });
  rmSync(root, { recursive: true, force: true });
}

const unsupported = evaluationRegistry().find(
  (entry) => entry.id === 'behavior:memory-autopilot-unprompted',
);
assert.ok(unsupported);
const adapter = createOpenCodeAdapter({
  probe: async () => ({ available: true, version: 'opencode v2.3.2' }),
});
assert.equal(adapter.id, 'opencode');
assert.equal((await adapter.probe?.())?.available, true);
assert.equal(
  (await adapter.execute(unsupported, {} as never, {} as never)).outcome,
  'evaluator-inconclusive',
);
