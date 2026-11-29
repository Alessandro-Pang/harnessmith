/**
 * Coverage driver for claude-probe and claude-transport: injected CLI probes,
 * invocation construction, and the bounded real-process transport exercised
 * against local stub executables. No real Claude model, network, or git.
 */
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClaudeEnvironment } from '../adapters/claude/claude-environment.js';
import { claudeProbeAsHostProbe, probeClaudeCli } from '../adapters/claude/claude-probe.js';
import {
  buildClaudeInvocation,
  runBoundedClaudeProcess,
} from '../adapters/claude/claude-transport.js';

const SESSION = '11111111-2222-4333-8444-555555555555';
const requiredFlags = '-p --output-format --session-id --resume --permission-mode';

// --- probeClaudeCli with injected command/locate ---------------------------
const locate = async () => '/usr/local/bin/claude';
const goodVersion = { exitCode: 0, stdout: '2.1.74 (Claude Code)\n', stderr: '' };
const probeOk = await probeClaudeCli(
  async (_exe, args) =>
    args[0] === '--version'
      ? goodVersion
      : { exitCode: 0, stdout: `${requiredFlags} --effort`, stderr: '' },
  locate,
);
assert.equal(probeOk.available, true);
if (probeOk.available) {
  assert.equal(probeOk.version, '2.1.74 (Claude Code)');
  assert.deepEqual(probeOk.capabilities, { permissionPrompts: false, effort: true });
}
const probePrompts = await probeClaudeCli(
  async (_exe, args) =>
    args[0] === '--version'
      ? goodVersion
      : { exitCode: 0, stdout: `${requiredFlags} --permission-prompts`, stderr: '' },
  locate,
);
assert.equal(probePrompts.available && probePrompts.capabilities.permissionPrompts, true);
assert.equal(probePrompts.available && probePrompts.capabilities.effort, false);
assert.deepEqual(
  await probeClaudeCli(
    async () => goodVersion,
    async () => null,
  ),
  {
    available: false,
    reason: 'Claude Code CLI is unavailable',
  },
);
const versionFail = await probeClaudeCli(
  async (_exe, args) =>
    args[0] === '--version'
      ? { exitCode: 1, stdout: '', stderr: 'err' }
      : { exitCode: 0, stdout: requiredFlags, stderr: '' },
  locate,
);
assert.equal(versionFail.available, false);
const versionEmpty = await probeClaudeCli(
  async (_exe, args) =>
    args[0] === '--version'
      ? { exitCode: 0, stdout: '  ', stderr: '' }
      : { exitCode: 0, stdout: requiredFlags, stderr: '' },
  locate,
);
assert.equal(versionEmpty.available, false);
const helpFail = await probeClaudeCli(
  async (_exe, args) =>
    args[0] === '--version' ? goodVersion : { exitCode: 2, stdout: '', stderr: 'err' },
  locate,
);
assert.equal(helpFail.available, false);
const helpEmpty = await probeClaudeCli(
  async (_exe, args) =>
    args[0] === '--version' ? goodVersion : { exitCode: 0, stdout: '', stderr: '' },
  locate,
);
assert.equal(helpEmpty.available, false);
const missingFlags = await probeClaudeCli(
  async (_exe, args) =>
    args[0] === '--version'
      ? goodVersion
      : { exitCode: 0, stdout: '-p --output-format', stderr: '' },
  locate,
);
assert.equal(missingFlags.available, false);
if (!missingFlags.available) assert.match(missingFlags.reason, /--session-id/u);

// --- claudeProbeAsHostProbe -------------------------------------------------
assert.deepEqual(claudeProbeAsHostProbe(probeOk), {
  available: true,
  version: '2.1.74 (Claude Code)',
});
assert.deepEqual(claudeProbeAsHostProbe({ available: false, reason: 'gone' }), {
  available: false,
  reason: 'gone',
});

// --- buildClaudeInvocation --------------------------------------------------
const invocation = buildClaudeInvocation({
  model: 'claude-sonnet-4-6',
  workspace: '/tmp/ws',
  sessionId: SESSION,
  addDirs: ['/tmp/mem'],
  capabilities: { permissionPrompts: true, effort: true },
});
assert.equal(invocation.executable, 'claude');
assert.equal(invocation.cwd, '/tmp/ws');
for (const flag of [
  '-p',
  '--output-format',
  'stream-json',
  '--verbose',
  '--model',
  '--permission-mode',
  'acceptEdits',
  '--session-id',
  SESSION,
  '--add-dir',
  '/tmp/mem',
  '--permission-prompts',
  'none',
  '--effort',
  'medium',
]) {
  assert.ok(invocation.args.includes(flag), `missing ${flag}`);
}
assert.ok(!invocation.args.some((arg) => /dangerously|bypassPermissions/u.test(arg)));
const resumed = buildClaudeInvocation({
  model: 'm',
  workspace: '/tmp/ws',
  resumeSessionId: SESSION,
});
assert.ok(resumed.args.includes('--resume') && !resumed.args.includes('--session-id'));
const defaultCaps = buildClaudeInvocation({ model: 'm', workspace: '/tmp/ws' });
assert.ok(
  defaultCaps.args.includes('--effort') && !defaultCaps.args.includes('--permission-prompts'),
);
const customExe = buildClaudeInvocation({
  model: 'm',
  workspace: '/tmp/ws',
  executable: '/bin/claude',
});
assert.equal(customExe.executable, '/bin/claude');
assert.throws(() => buildClaudeInvocation({ model: 'm', workspace: 'relative' }), /absolute/u);
assert.throws(
  () => buildClaudeInvocation({ model: '  ', workspace: '/tmp/ws' }),
  /explicit model/u,
);
assert.throws(
  () =>
    buildClaudeInvocation({
      model: 'm',
      workspace: '/tmp/ws',
      sessionId: SESSION,
      resumeSessionId: SESSION,
    }),
  /mutually exclusive/u,
);
assert.throws(
  () => buildClaudeInvocation({ model: 'm', workspace: '/tmp/ws', sessionId: 'nope' }),
  /UUID/u,
);
assert.throws(
  () => buildClaudeInvocation({ model: 'm', workspace: '/tmp/ws', resumeSessionId: 'nope' }),
  /UUID/u,
);

// --- runBoundedClaudeProcess against local stub executables ----------------
const root = mkdtempSync(join(tmpdir(), 'kyrbis-claude-transport-cov-'));
const stub = (name: string, body: string) => {
  const path = join(root, name);
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
};
try {
  const env = createClaudeEnvironment();
  const run = (
    executable: string,
    maxOutputBytes = 1_048_576,
    signal = new AbortController().signal,
  ) =>
    runBoundedClaudeProcess({
      invocation: { executable, args: [], cwd: root, env },
      prompt: 'p',
      signal,
      maxOutputBytes,
    });
  assert.deepEqual(
    await run(stub('ok', `printf '%s\\n' '{"type":"result","subtype":"success"}'`)),
    {
      kind: 'completed',
      exitCode: 0,
      stdout: '{"type":"result","subtype":"success"}',
      stderr: '',
    },
  );
  assert.deepEqual(await run(stub('auth', "echo 'Invalid API key' >&2; exit 1")), {
    kind: 'transport-failure',
    reason: 'auth',
  });
  assert.deepEqual(await run(stub('conn', "echo 'ECONNREFUSED' >&2; exit 1")), {
    kind: 'transport-failure',
    reason: 'connection',
  });
  const hostExit = await run(stub('exit', "echo 'crash' >&2; exit 3"));
  assert.equal(hostExit.kind, 'evaluator-failure');
  if (hostExit.kind === 'evaluator-failure' && hostExit.reason === 'host-exit')
    assert.equal(hostExit.exitCode, 3);
  assert.deepEqual(await run(stub('loud', "head -c 4096 /dev/zero | tr '\\0' 'a'"), 1024), {
    kind: 'evaluator-failure',
    reason: 'output-limit',
  });
  assert.deepEqual(await run(join(root, 'missing-claude')), {
    kind: 'transport-failure',
    reason: 'process-unavailable',
  });
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 30);
  assert.deepEqual(await run(stub('sleep', 'sleep 2'), 1_048_576, controller.signal), {
    kind: 'transport-failure',
    reason: 'canceled',
  });
  for (const bad of [0, -1, 1.5, 1_048_577]) {
    await assert.rejects(() => run(stub('ok', 'true'), bad), /output limit/u);
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}

process.stdout.write('OK claude-transport-coverage\n');
