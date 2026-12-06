import assert from 'node:assert/strict';
import { test } from 'vitest';
import * as transport from '../../../runner/host-process.js';
import * as codexInvocation from '../transport/codex-invocation.js';

const { buildCodexInvocation } = codexInvocation;

test('Codex invocation keeps the prompt on stdin and uses bounded safe flags', () => {
  const invocation = buildCodexInvocation({ executable: '/bin/codex', workspace: '/tmp/eval' });

  assert.deepEqual(invocation, {
    executable: '/bin/codex',
    args: [
      'exec',
      '--json',
      '--ephemeral',
      '--approve-for-me',
      '--skip-git-repo-check',
      '--cd',
      '/tmp/eval',
      '-',
    ],
    cwd: '/tmp/eval',
  });
  assert.equal(
    invocation.args.some((arg) => arg.includes('dangerously')),
    false,
  );
});

test('Codex invocation binds the explicitly authorized model', () => {
  const invocation = buildCodexInvocation({
    executable: '/bin/codex',
    workspace: '/tmp/eval',
    model: 'gpt-5.6-sol',
  });

  assert.deepEqual(invocation.args.slice(0, 3), ['exec', '--model', 'gpt-5.6-sol']);
});

test('Codex invocation requires an absolute disposable workspace', () => {
  assert.throws(() => buildCodexInvocation({ workspace: 'relative/eval' }), /absolute workspace/);
});

test('bounded host process sends the scenario prompt through stdin', async () => {
  const controller = new AbortController();
  const prompt = 'fixture prompt that must not appear in argv';
  const result = await transport.runBoundedHostProcess({
    invocation: {
      executable: process.execPath,
      args: [
        '-e',
        "process.stdin.setEncoding('utf8');let data='';process.stdin.on('data',chunk=>data+=chunk);process.stdin.on('end',()=>{process.stdout.write(data);process.stderr.write('fixture stderr')})",
      ],
      cwd: process.cwd(),
    },
    prompt,
    signal: controller.signal,
    maxOutputBytes: 1024,
  });

  assert.deepEqual(result, {
    kind: 'completed',
    exitCode: 0,
    stdout: prompt,
    stderr: 'fixture stderr',
  });
});

test('bounded host process applies the isolated Host environment', async () => {
  const result = await transport.runBoundedHostProcess({
    invocation: {
      executable: process.execPath,
      args: ['-e', "process.stdout.write(process.env.HARNESS_TEST_SENTINEL ?? 'missing')"],
      cwd: process.cwd(),
      env: { ...process.env, HARNESS_TEST_SENTINEL: 'isolated' },
    },
    prompt: 'fixture prompt',
    signal: new AbortController().signal,
    maxOutputBytes: 1024,
  });

  assert.equal(result.kind === 'completed' ? result.stdout : result.kind, 'isolated');
});

test('F05 bounded host process uses an allowlisted environment without inherited secrets or Git overrides', async () => {
  const previousSecret = process.env.HARNESS_TEST_SECRET_SENTINEL;
  const previousGitDir = process.env.GIT_DIR;
  process.env.HARNESS_TEST_SECRET_SENTINEL = 'safe-sentinel-not-a-secret';
  process.env.GIT_DIR = '/safe-sentinel-git-dir';
  try {
    const result = await transport.runBoundedHostProcess({
      invocation: {
        executable: process.execPath,
        args: [
          '-e',
          'process.stdout.write(JSON.stringify({path:Boolean(process.env.PATH),home:process.env.HOME,codexHome:process.env.CODEX_HOME,allowed:process.env.HARNESS_TEST_SENTINEL,secret:process.env.HARNESS_TEST_SECRET_SENTINEL,gitDir:process.env.GIT_DIR,evaluatorSetting:process.env.HARNESS_EVAL_OUTPUT_DIR}))',
        ],
        cwd: process.cwd(),
        env: {
          PATH: process.env.PATH,
          HOME: '/isolated-home',
          CODEX_HOME: '/isolated-codex-home',
          HARNESS_TEST_SENTINEL: 'isolated',
          GIT_DIR: '/explicit-git-dir-must-be-dropped',
          HARNESS_EVAL_OUTPUT_DIR: '/evaluator-runs-must-be-dropped',
        },
      },
      prompt: 'fixture prompt',
      signal: new AbortController().signal,
      maxOutputBytes: 1024,
    });

    assert.equal(result.kind, 'completed');
    if (result.kind !== 'completed') return;
    assert.deepEqual(JSON.parse(result.stdout), {
      path: true,
      home: '/isolated-home',
      codexHome: '/isolated-codex-home',
      allowed: 'isolated',
    });
  } finally {
    if (previousSecret === undefined) delete process.env.HARNESS_TEST_SECRET_SENTINEL;
    else process.env.HARNESS_TEST_SECRET_SENTINEL = previousSecret;
    if (previousGitDir === undefined) delete process.env.GIT_DIR;
    else process.env.GIT_DIR = previousGitDir;
  }
});

test('bounded host process rejects output limits outside the hard cap', async () => {
  const base = {
    invocation: { executable: process.execPath, args: ['-e', ''], cwd: process.cwd() },
    prompt: 'fixture prompt',
    signal: new AbortController().signal,
  };

  await assert.rejects(
    transport.runBoundedHostProcess({ ...base, maxOutputBytes: 0 }),
    /output limit/,
  );
  await assert.rejects(
    transport.runBoundedHostProcess({ ...base, maxOutputBytes: 1024 * 1024 + 1 }),
    /output limit/,
  );
});

test('bounded host process classifies runner cancellation as transport failure', async () => {
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 20);

  const result = await transport.runBoundedHostProcess({
    invocation: {
      executable: process.execPath,
      args: ['-e', 'setInterval(() => undefined, 1000)'],
      cwd: process.cwd(),
    },
    prompt: 'fixture prompt',
    signal: controller.signal,
    maxOutputBytes: 1024,
  });

  assert.deepEqual(result, { kind: 'transport-failure', reason: 'canceled' });
});

test('bounded host process classifies output overflow as evaluator failure', async () => {
  const result = await transport.runBoundedHostProcess({
    invocation: {
      executable: process.execPath,
      args: ['-e', "process.stdout.write('x'.repeat(128))"],
      cwd: process.cwd(),
    },
    prompt: 'fixture prompt',
    signal: new AbortController().signal,
    maxOutputBytes: 32,
  });

  assert.deepEqual(result, { kind: 'evaluator-failure', reason: 'output-limit' });
});

test('bounded host process applies the same hard cap to stderr', async () => {
  const result = await transport.runBoundedHostProcess({
    invocation: {
      executable: process.execPath,
      args: ['-e', "process.stderr.write('x'.repeat(128))"],
      cwd: process.cwd(),
    },
    prompt: 'fixture prompt',
    signal: new AbortController().signal,
    maxOutputBytes: 32,
  });

  assert.deepEqual(result, { kind: 'evaluator-failure', reason: 'output-limit' });
});

test('bounded host process classifies a missing executable as transport failure', async () => {
  const result = await transport.runBoundedHostProcess({
    invocation: {
      executable: 'kyrbis-missing-host-fixture',
      args: [],
      cwd: process.cwd(),
    },
    prompt: 'fixture prompt',
    signal: new AbortController().signal,
    maxOutputBytes: 1024,
  });

  assert.deepEqual(result, { kind: 'transport-failure', reason: 'process-unavailable' });
});

test('bounded host process classifies connection and provider-route failures as transport failure', async () => {
  for (const message of [
    'ECONNRESET',
    'WebSocket connection failed: TLS handshake',
    '{"type":"error","error":{"type":"provider.no-route","message":"Model unavailable: provider/model"}}',
    'No route to provider fixture-provider',
  ]) {
    const result = await transport.runBoundedHostProcess({
      invocation: {
        executable: process.execPath,
        args: ['-e', `process.stderr.write(${JSON.stringify(message)});process.exit(1)`],
        cwd: process.cwd(),
      },
      prompt: 'fixture prompt',
      signal: new AbortController().signal,
      maxOutputBytes: 1024,
    });

    assert.deepEqual(result, { kind: 'transport-failure', reason: 'connection' });
  }
});

test('bounded host process classifies an unrecognized host exit as evaluator failure', async () => {
  const result = await transport.runBoundedHostProcess({
    invocation: {
      executable: process.execPath,
      args: ['-e', "process.stderr.write('unexpected fixture failure');process.exit(2)"],
      cwd: process.cwd(),
    },
    prompt: 'fixture prompt',
    signal: new AbortController().signal,
    maxOutputBytes: 1024,
  });

  assert.deepEqual(result, {
    kind: 'evaluator-failure',
    reason: 'host-exit',
    exitCode: 2,
    stdout: '',
    stderr: 'unexpected fixture failure',
  });
});

test('Codex executor delegates completed output to the behavior evaluator', async () => {
  let observedPrompt = '';
  const execute = codexInvocation.createCodexHostEvalExecutor({
    workspace: '/tmp/eval',
    promptForScenario: (scenarioId) => `prompt:${scenarioId}`,
    runProcess: async (options) => {
      observedPrompt = options.prompt;
      assert.equal(options.invocation.args.includes(options.prompt), false);
      return {
        kind: 'completed',
        exitCode: 0,
        stdout:
          '{"type":"item.completed","item":{"type":"agent_message","text":"done"}}\n{"type":"turn.completed"}',
        stderr: '',
      };
    },
    evaluate: async (capture) => {
      assert.match(capture.stdout, /turn\.completed/);
      return { outcome: 'behavior-failed', termination: 'completed' };
    },
  });

  const result = await execute({
    scenarioId: 'safe-path',
    attempt: 1,
    maxAttempts: 2,
    deadlineMs: Date.now() + 1000,
    signal: new AbortController().signal,
  });

  assert.equal(observedPrompt, 'prompt:safe-path');
  assert.deepEqual(result, { outcome: 'behavior-failed', termination: 'completed' });
});

test('Codex executor binds the authorized model and isolated environment', async () => {
  const execute = codexInvocation.createCodexHostEvalExecutor({
    workspace: '/tmp/eval',
    model: 'gpt-5.6-sol',
    environment: { HARNESS_EVAL_SENTINEL: 'isolated' },
    promptForScenario: () => 'fixture prompt',
    runProcess: async ({ invocation }) => {
      assert.deepEqual(invocation.args.slice(0, 3), ['exec', '--model', 'gpt-5.6-sol']);
      assert.equal(invocation.env?.HARNESS_EVAL_SENTINEL, 'isolated');
      return {
        kind: 'completed',
        exitCode: 0,
        stdout:
          '{"type":"item.completed","item":{"type":"agent_message","text":"done"}}\n{"type":"turn.completed"}',
        stderr: '',
      };
    },
    evaluate: async () => ({ outcome: 'passed', termination: 'completed' }),
  });

  const result = await execute({
    scenarioId: 'machine-error-contract',
    attempt: 1,
    maxAttempts: 1,
    deadlineMs: Date.now() + 1000,
    signal: new AbortController().signal,
  });

  assert.equal(result.outcome, 'passed');
});

test('Codex executor maps process transport failures without calling the evaluator', async () => {
  const execute = codexInvocation.createCodexHostEvalExecutor({
    workspace: '/tmp/eval',
    promptForScenario: () => 'fixture prompt',
    runProcess: async () => ({ kind: 'transport-failure', reason: 'connection' }),
    evaluate: async () => {
      throw new Error('behavior evaluator must not run');
    },
  });

  const result = await execute({
    scenarioId: 'network',
    attempt: 1,
    maxAttempts: 2,
    deadlineMs: Date.now() + 1000,
    signal: new AbortController().signal,
  });

  assert.deepEqual(result, {
    outcome: 'infra-inconclusive',
    termination: 'transport-failure',
  });
});

test('Codex executor preserves process evaluator failures', async () => {
  const execute = codexInvocation.createCodexHostEvalExecutor({
    workspace: '/tmp/eval',
    promptForScenario: () => 'fixture prompt',
    runProcess: async () => ({ kind: 'evaluator-failure', reason: 'output-limit' }),
    evaluate: async () => {
      throw new Error('behavior evaluator must not run');
    },
  });

  const result = await execute({
    scenarioId: 'overflow',
    attempt: 1,
    maxAttempts: 2,
    deadlineMs: Date.now() + 1000,
    signal: new AbortController().signal,
  });

  assert.deepEqual(result, {
    outcome: 'evaluator-failed',
    termination: 'evaluator-failure',
  });
});

test('Codex executor exposes bounded host-exit diagnostics to the evidence layer', async () => {
  let observed: transport.HostProcessCapture | undefined;
  const execute = codexInvocation.createCodexHostEvalExecutor({
    workspace: '/tmp/eval',
    promptForScenario: () => 'fixture prompt',
    runProcess: async () => ({
      kind: 'evaluator-failure',
      reason: 'host-exit',
      exitCode: 2,
      stdout: 'bounded stdout',
      stderr: 'bounded stderr',
    }),
    observeCapture: (capture) => {
      observed = capture;
    },
    evaluate: async () => {
      throw new Error('behavior evaluator must not run');
    },
  });

  await execute({
    scenarioId: 'host-exit',
    attempt: 1,
    maxAttempts: 1,
    deadlineMs: Date.now() + 1000,
    signal: new AbortController().signal,
  });

  assert.deepEqual(observed, {
    kind: 'evaluator-failure',
    reason: 'host-exit',
    exitCode: 2,
    stdout: 'bounded stdout',
    stderr: 'bounded stderr',
  });
});

test('Codex executor never treats exit zero as passed when the evaluator crashes', async () => {
  const execute = codexInvocation.createCodexHostEvalExecutor({
    workspace: '/tmp/eval',
    promptForScenario: () => 'fixture prompt',
    runProcess: async () => ({
      kind: 'completed',
      exitCode: 0,
      stdout:
        '{"type":"item.completed","item":{"type":"agent_message","text":"done"}}\n{"type":"turn.completed"}',
      stderr: '',
    }),
    evaluate: async () => {
      throw new Error('fixture evaluator crash');
    },
  });

  const result = await execute({
    scenarioId: 'completed-without-verdict',
    attempt: 1,
    maxAttempts: 2,
    deadlineMs: Date.now() + 1000,
    signal: new AbortController().signal,
  });

  assert.deepEqual(result, {
    outcome: 'evaluator-failed',
    termination: 'evaluator-failure',
  });
});
