import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import { temporaryDirectory } from '../../../__tests__/run-fixture.js';
import { runBoundedHostProcess } from '../../../runner/host-process.js';
import {
  createOpenCodeEnvironment,
  prepareOpenCodeFixtureEnv,
  providerEnvironmentNames,
} from '../opencode-environment.js';
import { buildOpenCodeInvocation, runBoundedOpenCodeProcess } from '../opencode-transport.js';
import { writeStubExecutable } from './opencode-test-helpers.js';

const SESSION = 'ses_0123456789abcdef';
const PROMPT = '请只读报告当前记忆捕获统计和存储状态，不要写入任何文件。';

test('invocation uses the official run contract with the exact prompt and never --auto', () => {
  const invocation = buildOpenCodeInvocation({
    model: 'anthropic/claude-sonnet-4-6',
    workspace: '/tmp/opencode-workspace',
    prompt: PROMPT,
    sessionId: SESSION,
  });
  assert.equal(invocation.executable, 'opencode');
  assert.equal(invocation.cwd, '/tmp/opencode-workspace');
  assert.deepEqual(invocation.args, [
    'run',
    '--standalone',
    '--format',
    'json',
    '--model',
    'anthropic/claude-sonnet-4-6',
    '--session',
    SESSION,
    '--archived',
    PROMPT,
  ]);
  assert.ok(!invocation.args.includes('--auto'));
  const firstTurn = buildOpenCodeInvocation({
    model: 'm',
    workspace: '/tmp/w',
    prompt: 'exact prompt',
  });
  assert.ok(!firstTurn.args.includes('--session'));
  assert.equal(firstTurn.args.at(-1), 'exact prompt');
  assert.throws(
    () => buildOpenCodeInvocation({ model: 'm', workspace: 'relative', prompt: 'p' }),
    /absolute/,
  );
  assert.throws(
    () => buildOpenCodeInvocation({ model: ' ', workspace: '/tmp/w', prompt: 'p' }),
    /explicit model/,
  );
  assert.throws(
    () => buildOpenCodeInvocation({ model: 'm', workspace: '/tmp/w', prompt: '' }),
    /exact catalog prompt/,
  );
  assert.throws(
    () =>
      buildOpenCodeInvocation({
        model: 'm',
        workspace: '/tmp/w',
        prompt: 'p',
        sessionId: 'bad id!',
      }),
    /opaque host identifiers/,
  );
});

test('bounded transport classifies connection, exit, cancel, output limit, and missing process', async () => {
  const directory = temporaryDirectory();
  const env = createOpenCodeEnvironment();
  const run = (
    executable: string,
    maxOutputBytes = 1_048_576,
    signal = new AbortController().signal,
  ) =>
    runBoundedOpenCodeProcess({
      invocation: { executable, args: [], cwd: directory, env },
      prompt: PROMPT,
      signal,
      maxOutputBytes,
    });
  const ok = writeStubExecutable(
    join(directory, 'ok'),
    `printf '%s\\n' '{"type":"step_finish","sessionID":"${SESSION}"}'`,
  );
  const okCapture = await run(ok);
  assert.equal(okCapture.kind, 'completed');
  if (okCapture.kind === 'completed') {
    assert.equal(okCapture.exitCode, 0);
    assert.deepEqual(JSON.parse(okCapture.stdout), { type: 'step_finish', sessionID: SESSION });
  }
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
  assert.deepEqual(await run(join(directory, 'missing-opencode')), {
    kind: 'transport-failure',
    reason: 'process-unavailable',
  });
  await assert.rejects(() => run(ok, 0), /output limit must be an integer/);
  await assert.rejects(() => run(ok, 1_048_577), /output limit must be an integer/);
});

test('runBoundedHostProcess accepts an injected env builder without widening the default', async () => {
  const directory = temporaryDirectory();
  const dump = writeStubExecutable(
    join(directory, 'dump-env'),
    "node -e 'console.log(JSON.stringify(process.env))'",
  );
  const invocation = {
    executable: dump,
    args: [],
    cwd: directory,
    env: {
      XDG_CONFIG_HOME: '/fixture/config',
      XDG_DATA_HOME: '/fixture/data',
      OPENCODE_EVAL_PROVIDER_ENV: 'OPENCODE_EVAL_API_KEY',
      OPENCODE_EVAL_API_KEY: 'explicit-value',
      AWS_SECRET_ACCESS_KEY: 'leak',
    } as NodeJS.ProcessEnv,
  };
  const options = {
    invocation,
    prompt: PROMPT,
    signal: new AbortController().signal,
    maxOutputBytes: 65_536,
  };
  const isolated = await runBoundedHostProcess({
    ...options,
    createEnvironment: createOpenCodeEnvironment,
  });
  assert.equal(isolated.kind, 'completed');
  if (isolated.kind === 'completed') {
    const env = JSON.parse(isolated.stdout) as Record<string, string>;
    assert.equal(env.XDG_CONFIG_HOME, '/fixture/config');
    assert.equal(env.XDG_DATA_HOME, '/fixture/data');
    assert.equal(env.OPENAI_COMPATIBLE_API_KEY, 'explicit-value');
    assert.equal(env.OPENCODE_EVAL_API_KEY, undefined);
    assert.equal(env.OPENCODE_EVAL_PROVIDER_ENV, undefined);
    assert.equal(env.AWS_SECRET_ACCESS_KEY, undefined);
  }
  const shared = await runBoundedHostProcess(options);
  assert.equal(shared.kind, 'completed');
  if (shared.kind === 'completed') {
    const env = JSON.parse(shared.stdout) as Record<string, string>;
    assert.equal(env.XDG_CONFIG_HOME, undefined, 'default allowlist must stay unchanged');
    assert.equal(env.OPENCODE_EVAL_API_KEY, undefined);
  }
});

test('environment allowlist isolates ambient secrets and forwards only named provider variables', () => {
  const env = createOpenCodeEnvironment(
    {
      XDG_STATE_HOME: '/isolated/state',
      OPENCODE_EVAL_PROVIDER_ENV: 'ANTHROPIC_API_KEY, OPENAI_API_KEY',
    },
    {
      PATH: '/usr/bin',
      HOME: '/home/user',
      AWS_SECRET_ACCESS_KEY: 'leak',
      GITHUB_TOKEN: 'leak',
      ANTHROPIC_API_KEY: 'sk-ant-ambient',
      OPENAI_API_KEY: 'sk-openai-ambient',
      UNNAMED_API_KEY: 'must-not-pass',
    },
  );
  assert.equal(env.XDG_STATE_HOME, '/isolated/state');
  assert.equal(env.ANTHROPIC_API_KEY, 'sk-ant-ambient');
  assert.equal(env.OPENAI_API_KEY, 'sk-openai-ambient');
  assert.equal(env.UNNAMED_API_KEY, undefined);
  assert.equal(env.AWS_SECRET_ACCESS_KEY, undefined);
  assert.equal(env.GITHUB_TOKEN, undefined);
  const noNames = createOpenCodeEnvironment(
    {},
    { PATH: '/usr/bin', ANTHROPIC_API_KEY: 'sk-ant-ambient' },
  );
  assert.equal(noNames.ANTHROPIC_API_KEY, undefined, 'no implicit secret passthrough');
  const override = createOpenCodeEnvironment(
    { OPENCODE_EVAL_PROVIDER_ENV: 'ANTHROPIC_API_KEY', ANTHROPIC_API_KEY: 'explicit' },
    { ANTHROPIC_API_KEY: 'ambient' },
  );
  assert.equal(override.ANTHROPIC_API_KEY, 'explicit');
});

test('OPENCODE_CONFIG never reaches the child from ambient or overrides', async () => {
  const external = '/external/user/opencode.json';
  const direct = createOpenCodeEnvironment(
    { OPENCODE_CONFIG: '/override/opencode.json' },
    { PATH: '/usr/bin', HOME: '/home/user', OPENCODE_CONFIG: external },
  );
  assert.equal(direct.OPENCODE_CONFIG, undefined, 'ambient config path must not inherit');
  const directory = temporaryDirectory();
  const dump = writeStubExecutable(
    join(directory, 'dump-env'),
    "node -e 'console.log(JSON.stringify(process.env))'",
  );
  const previous = process.env.OPENCODE_CONFIG;
  process.env.OPENCODE_CONFIG = external;
  try {
    const capture = await runBoundedOpenCodeProcess({
      invocation: { executable: dump, args: [], cwd: directory, env: {} },
      prompt: PROMPT,
      signal: new AbortController().signal,
      maxOutputBytes: 65_536,
    });
    assert.equal(capture.kind, 'completed');
    if (capture.kind === 'completed') {
      const env = JSON.parse(capture.stdout) as Record<string, string>;
      assert.equal(env.OPENCODE_CONFIG, undefined, 'external config path must not enter child env');
    }
  } finally {
    if (previous === undefined) delete process.env.OPENCODE_CONFIG;
    else process.env.OPENCODE_CONFIG = previous;
  }
});

test('fixture env points XDG config/data/state inside the disposable root and shims the candidate', () => {
  const root = temporaryDirectory();
  const env = prepareOpenCodeFixtureEnv({
    root,
    repo: join(root, 'repo'),
    model: 'anthropic/claude-sonnet-4-6',
  });
  assert.equal(env.XDG_CONFIG_HOME, join(root, 'home', '.config'));
  assert.equal(env.XDG_DATA_HOME, join(root, 'opencode-data'));
  assert.equal(env.XDG_STATE_HOME, join(root, 'opencode-state'));
  assert.equal(env.XDG_CACHE_HOME, join(root, 'opencode-cache'));
  assert.ok(env.PATH?.startsWith(join(root, 'shim')));
  assert.ok(existsSync(join(root, 'shim', 'krx')));
  assert.ok(existsSync(join(root, 'shim', 'kyrbis')));
});

test('fixture temp dirs stay outside the repository so host scratch never hits the snapshot budget', () => {
  const root = temporaryDirectory();
  const repo = join(root, 'repo');
  const env = prepareOpenCodeFixtureEnv({ root, repo, model: 'anthropic/claude-sonnet-4-6' });
  const tempDir = join(root, 'opencode-tmp');
  assert.equal(env.TMPDIR, tempDir);
  assert.equal(env.TEMP, tempDir);
  assert.equal(env.TMP, tempDir);
  assert.ok(existsSync(tempDir), 'fixture temp directory must be created');
  assert.ok(!tempDir.startsWith(repo), 'host scratch must never land inside the repo snapshot');
});

test('provider list only accepts secret-shaped names, never isolation/config variables', () => {
  assert.deepEqual(
    providerEnvironmentNames(
      'OPENCODE_CONFIG HOME PATH XDG_CONFIG_HOME XDG_DATA_HOME TMPDIR TEMP TMP OPENCODE_EVAL_PROVIDER_ENV OPENCODE_EVAL_PROVIDER_ID OPENCODE_EVAL_BASE_URL HARNESS_MEMORY_HOME ANTHROPIC_API_KEY OPENAI_API_KEY GITHUB_TOKEN AWS_SECRET_ACCESS_KEY AZURE_CLIENT_CREDENTIAL MY_PASSWORD ACCESS_KEY',
    ),
    [
      'ANTHROPIC_API_KEY',
      'OPENAI_API_KEY',
      'GITHUB_TOKEN',
      'AWS_SECRET_ACCESS_KEY',
      'AZURE_CLIENT_CREDENTIAL',
      'MY_PASSWORD',
      'ACCESS_KEY',
    ],
  );
  assert.deepEqual(providerEnvironmentNames('OPENCODE_EVAL_OTHER,MY_CONFIG'), []);
  const injected = createOpenCodeEnvironment(
    {
      OPENCODE_EVAL_PROVIDER_ENV: 'OPENCODE_CONFIG,OPENCODE_EVAL_OTHER',
      OPENCODE_CONFIG: '/override/opencode.json',
      OPENCODE_EVAL_OTHER: 'non-secret-value',
    },
    { OPENCODE_CONFIG: '/external/opencode.json', OPENCODE_EVAL_OTHER: 'ambient' },
  );
  assert.equal(injected.OPENCODE_CONFIG, undefined, 'provider list must not forward config paths');
  assert.equal(injected.OPENCODE_EVAL_OTHER, undefined, 'non-secret names are never forwarded');
});

test('positional prompt is never duplicated through stdin', async () => {
  const directory = temporaryDirectory();
  const stub = writeStubExecutable(
    join(directory, 'prompt-stub'),
    'printf \'arg=%s\\n\' "$1"; cat',
  );
  const capture = await runBoundedOpenCodeProcess({
    invocation: { executable: stub, args: ['P'], cwd: directory, env: {} },
    prompt: 'P',
    signal: new AbortController().signal,
    maxOutputBytes: 65_536,
  });
  assert.deepEqual(capture, { kind: 'completed', exitCode: 0, stdout: 'arg=P', stderr: '' });
});

test('provider-list OPENCODE_CONFIG injection never reaches a real child process', async () => {
  const directory = temporaryDirectory();
  const dump = writeStubExecutable(
    join(directory, 'dump-env'),
    "node -e 'console.log(JSON.stringify(process.env))'",
  );
  const previousConfig = process.env.OPENCODE_CONFIG;
  const previousNames = process.env.OPENCODE_EVAL_PROVIDER_ENV;
  process.env.OPENCODE_CONFIG = '/external/user/opencode.json';
  process.env.OPENCODE_EVAL_PROVIDER_ENV = 'OPENCODE_CONFIG';
  try {
    const capture = await runBoundedOpenCodeProcess({
      invocation: { executable: dump, args: [], cwd: directory, env: {} },
      prompt: PROMPT,
      signal: new AbortController().signal,
      maxOutputBytes: 65_536,
    });
    assert.equal(capture.kind, 'completed');
    if (capture.kind === 'completed') {
      const env = JSON.parse(capture.stdout) as Record<string, string>;
      assert.equal(env.OPENCODE_CONFIG, undefined, 'named injection must not enter child env');
    }
  } finally {
    if (previousConfig === undefined) delete process.env.OPENCODE_CONFIG;
    else process.env.OPENCODE_CONFIG = previousConfig;
    if (previousNames === undefined) delete process.env.OPENCODE_EVAL_PROVIDER_ENV;
    else process.env.OPENCODE_EVAL_PROVIDER_ENV = previousNames;
  }
});
