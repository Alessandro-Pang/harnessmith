import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'vitest';
import { temporaryDirectory } from '../../../__tests__/run-fixture.js';
import { evaluationRegistry } from '../../../suites/registry/eval-suite-registry.js';
import { registeredHostAdapters, resolveHostAdapter } from '../../registry.js';
import { createClaudeAdapter } from '../claude-adapter.js';
import { CLAUDE_CORE_MEMORY_SCENARIOS, isClaudeCoreCase } from '../claude-core.js';
import { createClaudeEnvironment } from '../claude-environment.js';
import { normalizeClaudeTurn } from '../claude-normalize.js';
import { probeClaudeCli } from '../claude-probe.js';
import { buildClaudeInvocation, runBoundedClaudeProcess } from '../claude-transport.js';
import { extractClaudeTypedWriterOutput } from '../claude-writer-evidence.js';
import {
  claudeEntry,
  claudeStreamJson,
  completedCapture,
  writeStubExecutable,
} from './claude-test-helpers.js';

const SESSION = '11111111-2222-4333-8444-555555555555';

test('registry resolves claude-code and the Core subset is explicit and memory-only', () => {
  assert.ok(registeredHostAdapters().includes('claude-code'));
  const adapter = resolveHostAdapter('claude-code');
  assert.equal(adapter.id, 'claude-code');
  assert.equal(adapter.reasoningEffort, 'medium');
  const entries = evaluationRegistry();
  const core = entries.filter(isClaudeCoreCase);
  assert.equal(core.length, CLAUDE_CORE_MEMORY_SCENARIOS.length * 2);
  assert.ok(core.every((entry) => entry.family === 'memory'));
  assert.ok(
    entries.filter((entry) => entry.family !== 'memory').every((entry) => !isClaudeCoreCase(entry)),
  );
  assert.equal(isClaudeCoreCase(claudeEntry('handoff')), false);
  assert.equal(isClaudeCoreCase(claudeEntry('explicit-profile', 1)), false);
  assert.equal(isClaudeCoreCase(claudeEntry('close-input', 1)), false);
  assert.equal(isClaudeCoreCase(claudeEntry('one-shot-request')), true);
  assert.equal(isClaudeCoreCase(claudeEntry('status-readonly', 1)), true);
});

test('invocation uses official -p stream-json with bounded permissions and never a bypass', () => {
  const invocation = buildClaudeInvocation({
    model: 'claude-sonnet-4-6',
    workspace: '/tmp/claude-workspace',
    sessionId: SESSION,
    addDirs: ['/tmp/claude-memory'],
    capabilities: { permissionPrompts: false, effort: true },
  });
  assert.equal(invocation.executable, 'claude');
  assert.equal(invocation.cwd, '/tmp/claude-workspace');
  for (const flag of [
    '-p',
    '--output-format',
    'stream-json',
    '--verbose',
    '--model',
    'claude-sonnet-4-6',
    '--permission-mode',
    'acceptEdits',
    '--session-id',
    SESSION,
    '--add-dir',
    '/tmp/claude-memory',
    '--effort',
    'medium',
  ]) {
    assert.ok(invocation.args.includes(flag), `missing ${flag}`);
  }
  assert.ok(!invocation.args.includes('--permission-prompts'));
  assert.ok(!invocation.args.some((arg) => /dangerously|bypassPermissions/u.test(arg)));
  const prompted = buildClaudeInvocation({
    model: 'm',
    workspace: '/tmp/w',
    capabilities: { permissionPrompts: true, effort: false },
  });
  assert.deepEqual(prompted.args.slice(prompted.args.indexOf('--permission-prompts')), [
    '--permission-prompts',
    'none',
  ]);
  assert.ok(!prompted.args.includes('--effort'));
  const resumed = buildClaudeInvocation({
    model: 'm',
    workspace: '/tmp/w',
    resumeSessionId: SESSION,
  });
  assert.ok(resumed.args.includes('--resume') && !resumed.args.includes('--session-id'));
  assert.throws(
    () =>
      buildClaudeInvocation({
        model: 'm',
        workspace: '/tmp/w',
        sessionId: SESSION,
        resumeSessionId: SESSION,
      }),
    /mutually exclusive/,
  );
  assert.throws(
    () => buildClaudeInvocation({ model: 'm', workspace: '/tmp/w', sessionId: 'nope' }),
    /UUID/,
  );
  assert.throws(() => buildClaudeInvocation({ model: 'm', workspace: 'relative' }), /absolute/);
});

test('probe only runs version/help and decides optional flags from the installed build', async () => {
  const calls: string[][] = [];
  const locate = async () => '/usr/local/bin/claude';
  const runCommand = async (_executable: string, args: string[]) => {
    calls.push(args);
    if (args[0] === '--version')
      return { exitCode: 0, stdout: '2.1.74 (Claude Code)\n', stderr: '' };
    return {
      exitCode: 0,
      stdout: '-p --output-format --session-id --resume --permission-mode --effort',
      stderr: '',
    };
  };
  const probed = await probeClaudeCli(runCommand, locate);
  assert.deepEqual(calls, [['--version'], ['--help']]);
  assert.equal(probed.available, true);
  if (probed.available) {
    assert.equal(probed.version, '2.1.74 (Claude Code)');
    assert.deepEqual(probed.capabilities, { permissionPrompts: false, effort: true });
  }
  const withPrompts = await probeClaudeCli(
    async (_executable, args) =>
      args[0] === '--version'
        ? { exitCode: 0, stdout: '9.9.9', stderr: '' }
        : {
            exitCode: 0,
            stdout:
              '-p --output-format --session-id --resume --permission-mode --permission-prompts',
            stderr: '',
          },
    locate,
  );
  assert.equal(withPrompts.available && withPrompts.capabilities.permissionPrompts, true);
  assert.equal((await probeClaudeCli(runCommand, async () => null)).available, false);
  const missingFlags = await probeClaudeCli(
    async (_executable, args) =>
      args[0] === '--version'
        ? { exitCode: 0, stdout: '0.0.1', stderr: '' }
        : { exitCode: 0, stdout: '-p --output-format', stderr: '' },
    locate,
  );
  assert.equal(missingFlags.available, false);
  if (!missingFlags.available) assert.match(missingFlags.reason, /--session-id/);
});

test('bounded transport classifies auth, connection, exit, cancel, output limit, and missing process', async () => {
  const directory = temporaryDirectory();
  const env = createClaudeEnvironment();
  const run = (
    executable: string,
    maxOutputBytes = 1_048_576,
    signal = new AbortController().signal,
  ) =>
    runBoundedClaudeProcess({
      invocation: { executable, args: [], cwd: directory, env },
      prompt: 'catalog prompt',
      signal,
      maxOutputBytes,
    });
  const ok = writeStubExecutable(
    join(directory, 'ok'),
    `printf '%s\\n' '{"type":"result","subtype":"success","is_error":false,"session_id":"${SESSION}"}'`,
  );
  const okCapture = await run(ok);
  assert.equal(okCapture.kind, 'completed');
  if (okCapture.kind === 'completed') {
    assert.equal(okCapture.exitCode, 0);
    assert.equal(okCapture.stderr, '');
    assert.deepEqual(JSON.parse(okCapture.stdout), {
      type: 'result',
      subtype: 'success',
      is_error: false,
      session_id: SESSION,
    });
  }
  const auth = writeStubExecutable(
    join(directory, 'auth'),
    "echo 'Invalid API key · please run /login' >&2; exit 1",
  );
  assert.deepEqual(await run(auth), { kind: 'transport-failure', reason: 'auth' });
  const connection = writeStubExecutable(
    join(directory, 'conn'),
    "echo 'ECONNREFUSED while connecting' >&2; exit 1",
  );
  assert.deepEqual(await run(connection), { kind: 'transport-failure', reason: 'connection' });
  const hostExit = writeStubExecutable(
    join(directory, 'exit'),
    "echo 'unexpected crash' >&2; exit 3",
  );
  const exited = await run(hostExit);
  assert.equal(exited.kind, 'evaluator-failure');
  if (exited.kind === 'evaluator-failure' && exited.reason === 'host-exit')
    assert.equal(exited.exitCode, 3);
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 30);
  const sleeper = writeStubExecutable(join(directory, 'sleep'), 'sleep 5');
  assert.deepEqual(await run(sleeper, 1_048_576, controller.signal), {
    kind: 'transport-failure',
    reason: 'canceled',
  });
  const loud = writeStubExecutable(
    join(directory, 'loud'),
    "head -c 4096 /dev/zero | tr '\\0' 'a'",
  );
  assert.deepEqual(await run(loud, 1024), { kind: 'evaluator-failure', reason: 'output-limit' });
  assert.deepEqual(await run(join(directory, 'missing-claude')), {
    kind: 'transport-failure',
    reason: 'process-unavailable',
  });
});

test('normalization extracts session, tool actions, denials, and typed writer output', () => {
  const writerJson = '{"version":1,"action":"created","kind":"profile"}';
  const stdout = claudeStreamJson({
    sessionId: SESSION,
    command: 'krx memory reconcile-profile --payload-file /tmp/p.json --json',
    commandOutput: writerJson,
  });
  const evidence = normalizeClaudeTurn(stdout);
  assert.equal(evidence.completed, true);
  assert.equal(evidence.sessionId, SESSION);
  assert.equal(evidence.model, 'claude-sonnet-4-6');
  assert.equal(evidence.toolActions.length, 1);
  assert.equal(evidence.toolActions[0]?.kind, 'execute');
  assert.equal(evidence.toolActions[0]?.outcome, 'completed');
  assert.deepEqual(extractClaudeTypedWriterOutput([evidence]), {
    action: 'created',
    reasonCode: 'typed-output-missing',
  });
  const denied = normalizeClaudeTurn(
    claudeStreamJson({
      sessionId: SESSION,
      command: 'krx memory check global --json',
      denialToolUseIds: ['toolu-1'],
    }),
  );
  assert.equal(denied.toolActions[0]?.outcome, 'blocked');
  assert.equal(denied.toolActions[0]?.approval, 'denied');
  const errored = normalizeClaudeTurn(
    claudeStreamJson({ sessionId: SESSION, subtype: 'error_during_execution', isError: true }),
  );
  assert.equal(errored.completed, false);
  assert.equal(errored.completionError, 'result-error_during_execution');
  const missing = normalizeClaudeTurn(
    'not json\n{"type":"system","subtype":"init","session_id":"x"}\n',
  );
  assert.equal(missing.completed, false);
  assert.equal(missing.completionError, 'missing-result-event');
  assert.equal(extractClaudeTypedWriterOutput([missing]), undefined);
  const finalReplyOnly = normalizeClaudeTurn(
    claudeStreamJson({ sessionId: SESSION, resultText: '{"action":"created"}' }),
  );
  assert.equal(extractClaudeTypedWriterOutput([finalReplyOnly]), undefined);
});

test('adapter probe maps to the shared contract and unsupported cases stay inconclusive', async () => {
  let hostCalls = 0;
  const adapter = createClaudeAdapter({
    probe: async () => ({
      available: true,
      version: 'mock 2.1.74',
      capabilities: { permissionPrompts: false, effort: true },
    }),
    runProcess: async () => {
      hostCalls += 1;
      return completedCapture(claudeStreamJson({ sessionId: SESSION }));
    },
  });
  assert.deepEqual(await adapter.probe(), { available: true, version: 'mock 2.1.74' });
  const behavior = evaluationRegistry().find((entry) => entry.family === 'behavior');
  assert.ok(behavior);
  const result = await adapter.execute(
    behavior,
    {
      scenarioId: behavior.id,
      attempt: 1,
      maxAttempts: 2,
      deadlineMs: Date.now() + 1000,
      signal: new AbortController().signal,
    },
    {
      packageArtifact: '/tmp/unused.tgz',
      expectedPackageSha256: 'a'.repeat(64),
      model: 'm',
      concurrency: 1,
      scenarioBudgetMs: 1000,
      matrixBudgetMs: 1000,
      maxOutputBytes: 1024,
      outputDir: '/tmp/unused-evidence',
      hostVersion: 'mock',
    },
  );
  assert.deepEqual(result, {
    outcome: 'evaluator-inconclusive',
    termination: 'semantic-review-required',
  });
  assert.equal(hostCalls, 0);
});

test('environment allowlist isolates ambient secrets and forwards credentials only when declared', () => {
  const env = createClaudeEnvironment(
    { CLAUDE_CONFIG_DIR: '/isolated', ANTHROPIC_API_KEY: 'sk-ant-explicit' },
    {
      PATH: '/usr/bin',
      HOME: '/home/user',
      AWS_SECRET_ACCESS_KEY: 'leak',
      GITHUB_TOKEN: 'leak',
      ANTHROPIC_API_KEY: 'sk-ant-ambient',
    },
  );
  assert.equal(env.CLAUDE_CONFIG_DIR, '/isolated');
  // An evaluated Host may run arbitrary commands, so an undeclared credential never reaches it.
  assert.equal(env.ANTHROPIC_API_KEY, undefined);
  assert.equal(env.AWS_SECRET_ACCESS_KEY, undefined);
  assert.equal(env.GITHUB_TOKEN, undefined);
  const declared = createClaudeEnvironment(
    {},
    {
      PATH: '/usr/bin',
      ANTHROPIC_API_KEY: 'sk-ant-ambient',
      CLAUDE_EVAL_PROVIDER_ENV: 'ANTHROPIC_API_KEY',
    },
  );
  assert.equal(declared.ANTHROPIC_API_KEY, 'sk-ant-ambient');
  assert.equal(declared.CLAUDE_EVAL_PROVIDER_ENV, undefined);
});
