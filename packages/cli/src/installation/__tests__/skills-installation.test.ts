import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { onTestFinished, test } from 'vitest';
import { run } from '../../cli.js';
import type { Io } from '../../shared/types.js';

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-skills-install-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: root,
    CODEX_HOME: join(root, 'codex-home'),
    DSH_HOME: join(root, 'custom-dsh'),
    PI_CODING_AGENT_DIR: join(root, 'custom-pi'),
    HARNESS_STATE_HOME: join(root, 'state'),
    HARNESS_MEMORY_HOME: join(root, 'memory'),
    HARNESS_PERSONAL_HOME: join(root, 'rules'),
    HARNESS_REPOSITORY_ROOT: root,
    HARNESS_OWNER: 'skills-install-test',
    DISABLE_TELEMETRY: '1',
  };
  delete env.HARNESS_HOME;
  return { root, env };
}

async function executeResult(env: NodeJS.ProcessEnv, args: string[]) {
  const logs: string[] = [];
  const errors: string[] = [];
  const io: Io = {
    log: (message = '', ...optional) => logs.push([message, ...optional].join(' ')),
    error: (message = '', ...optional) => errors.push([message, ...optional].join(' ')),
  };
  const status = await run(args, {
    env,
    io,
    input: new PassThrough(),
    output: new PassThrough(),
  });
  return { status, logs, errors };
}

async function execute(env: NodeJS.ProcessEnv, args: string[]) {
  const result = await executeResult(env, args);
  assert.equal(result.status, 0, [...result.logs, ...result.errors].join('\n'));
  return result;
}

test('install and uninstall delegate the matching skill to skills and only render AGENTS.md in the host', async () => {
  const { root, env } = fixture();
  const skill = join(root, '.agents', 'skills', 'krx-harness');
  const hostEntry = join(root, 'codex-home', 'AGENTS.md');
  const formerHub = join(root, '.agents', 'harnessmith');

  await execute(env, ['install', '--agent', 'codex', '--no-init-global', '--yes']);

  assert.equal(existsSync(join(skill, 'SKILL.md')), true);
  assert.equal(existsSync(join(skill, 'scripts', 'krx.mjs')), false);
  assert.equal(existsSync(join(skill, 'dist')), false);
  assert.doesNotMatch(readFileSync(join(skill, 'SKILL.md'), 'utf8'), /\{\{HARNESS_/);
  assert.match(
    readFileSync(join(skill, 'SKILL.md'), 'utf8'),
    new RegExp(root.replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&')),
  );
  assert.equal(existsSync(join(root, '.kyrbis', 'dist')), false);
  assert.equal(existsSync(join(root, '.kyrbis', 'scripts')), false);
  assert.equal(lstatSync(hostEntry).isSymbolicLink(), false);
  assert.match(readFileSync(hostEntry, 'utf8'), /`krx`/);
  assert.equal(existsSync(formerHub), false);

  await execute(env, ['uninstall', '--agent', 'codex', '--yes']);

  assert.equal(existsSync(skill), false);
  assert.equal(existsSync(hostEntry), false);
  assert.equal(existsSync(formerHub), false);
});

test('a refused uninstall leaves both the skill and modified instructions untouched', async () => {
  const { root, env } = fixture();
  const skill = join(root, '.agents', 'skills', 'krx-harness');
  const hostEntry = join(root, 'codex-home', 'AGENTS.md');
  await execute(env, ['install', '--agent', 'codex', '--no-init-global', '--yes']);
  writeFileSync(hostEntry, `${readFileSync(hostEntry, 'utf8')}\nlocal edit\n`);

  const result = await executeResult(env, ['uninstall', '--agent', 'codex', '--yes', '--json']);

  assert.notEqual(result.status, 0);
  assert.match(result.errors.join('\n'), /modified/i);
  assert.ok(existsSync(join(skill, 'SKILL.md')));
  assert.match(readFileSync(hostEntry, 'utf8'), /local edit/);
});

test('uninstalling DeepSeek preserves the shared skill while custom-home Pi remains installed', async () => {
  const { root, env } = fixture();
  const skill = join(root, '.agents', 'skills', 'krx-harness', 'SKILL.md');
  await execute(env, ['install', '--agent', 'deepseek,pi', '--no-init-global', '--yes']);
  assert.equal(existsSync(skill), true);

  await execute(env, ['uninstall', '--agent', 'deepseek', '--yes']);

  assert.equal(existsSync(skill), true);
  assert.equal(existsSync(join(root, 'custom-pi', 'AGENTS.md')), true);
});

test('uninstalling custom-home Pi preserves the shared skill while DeepSeek remains installed', async () => {
  const { root, env } = fixture();
  const skill = join(root, '.agents', 'skills', 'krx-harness', 'SKILL.md');
  await execute(env, ['install', '--agent', 'deepseek,pi', '--no-init-global', '--yes']);
  assert.equal(existsSync(skill), true);

  await execute(env, ['uninstall', '--agent', 'pi', '--yes']);

  assert.equal(existsSync(skill), true);
  assert.equal(existsSync(join(root, 'custom-dsh', 'AGENTS.md')), true);
});

test('installing DeepSeek with a custom DSH_AGENTS_HOME fails closed before writing the skill', async () => {
  const { root, env } = fixture();
  env.DSH_AGENTS_HOME = join(root, 'custom-agents');
  const result = await executeResult(env, [
    'install',
    '--agent',
    'deepseek',
    '--no-init-global',
    '--yes',
    '--json',
  ]);
  assert.notEqual(result.status, 0);
  assert.match(result.errors.join('\n'), /DSH_AGENTS_HOME/i);
  assert.equal(existsSync(join(root, 'custom-agents', 'skills', 'krx-harness')), false);
  assert.equal(existsSync(join(root, '.agents', 'skills', 'krx-harness')), false);
});

test('canonical skills IDs are declarative: kimi-code-cli and claude-code install under their own names', async () => {
  const { root, env } = fixture();
  env.CLAUDE_CONFIG_DIR = join(root, 'claude-home');

  await execute(env, ['install', '--agent', 'kimi-code-cli', '--no-init-global', '--yes']);
  assert.equal(existsSync(join(root, '.agents', 'skills', 'krx-harness', 'SKILL.md')), true);
  await execute(env, ['uninstall', '--agent', 'kimi-code-cli', '--yes']);
  assert.equal(existsSync(join(root, '.agents', 'skills', 'krx-harness')), false);

  await execute(env, ['install', '--agent', 'claude-code', '--no-init-global', '--yes']);
  assert.equal(existsSync(join(root, 'claude-home', 'skills', 'krx-harness', 'SKILL.md')), true);
  await execute(env, ['uninstall', '--agent', 'claude-code', '--yes']);
  assert.equal(existsSync(join(root, 'claude-home', 'skills', 'krx-harness')), false);
});

test('uninstalling one shared-skill peer keeps ~/.agents/skills for the remaining peer', async () => {
  const { root, env } = fixture();
  const skill = join(root, '.agents', 'skills', 'krx-harness', 'SKILL.md');
  await execute(env, ['install', '--agent', 'cline,warp', '--no-init-global', '--yes']);
  assert.equal(existsSync(skill), true);
  assert.equal(existsSync(join(root, '.agents', 'AGENTS.md')), true);

  await execute(env, ['uninstall', '--agent', 'cline', '--yes']);

  assert.equal(existsSync(skill), true, 'warp still owns the shared skill root');
  assert.equal(
    existsSync(join(root, '.agents', 'AGENTS.md')),
    true,
    'warp still owns the shared instruction',
  );
  assert.equal(existsSync(join(root, '.cline', '.kyrbis', 'install.json')), false);

  await execute(env, ['uninstall', '--agent', 'warp', '--yes']);
  assert.equal(existsSync(skill), false);
  assert.equal(existsSync(join(root, '.agents', 'AGENTS.md')), false);
});
