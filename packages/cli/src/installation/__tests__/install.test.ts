import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { onTestFinished, test } from 'vitest';
import { elementAt } from '../../../../krx/src/__tests__/helpers/harness.js';
import { defaultAgentNames } from '../../adapters/adapter-registry.js';

const packageRoot = fileURLToPath(new URL('../../..', import.meta.url));
const cli = join(packageRoot, '..', '..', 'bin', 'kyrbis.mjs');
const runtimeCli = join(packageRoot, '..', '..', 'bin', 'krx.mjs');

function testEnv(root: string, overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return {
    ...process.env,
    HOME: root,
    CODEX_HOME: join(root, 'codex-home'),
    CLAUDE_CONFIG_DIR: join(root, 'claude-home'),
    OPENCODE_CONFIG_DIR: join(root, 'opencode-home'),
    KIMI_CODE_HOME: join(root, 'kimi-home'),
    DSH_HOME: join(root, 'dsh-home'),
    PI_CODING_AGENT_DIR: join(root, 'pi-home'),
    HARNESS_MEMORY_HOME: join(root, 'agent-docs'),
    HARNESS_PERSONAL_HOME: join(root, 'personal-harness'),
    HARNESS_REPOSITORY_ROOT: join(root, 'repos'),
    HARNESS_OWNER: 'package-test',
    ...overrides,
  };
}

function execute(root: string, args: string[]): string {
  const result = spawnSync(process.execPath, [cli, ...args], {
    cwd: root,
    encoding: 'utf8',
    env: testEnv(root),
  });
  assert.equal(result.status, 0, `${args.join(' ')}\n${result.stdout}\n${result.stderr}`);
  return result.stdout;
}

function executeRuntime(root: string, args: string[]): string {
  const result = spawnSync(process.execPath, [runtimeCli, ...args], {
    cwd: root,
    encoding: 'utf8',
    env: testEnv(root),
  });
  assert.equal(result.status, 0, `${args.join(' ')}\n${result.stdout}\n${result.stderr}`);
  return result.stdout;
}

function executeResult(root: string, args: string[], envOverrides: NodeJS.ProcessEnv = {}) {
  return spawnSync(process.execPath, [cli, ...args], {
    cwd: root,
    encoding: 'utf8',
    env: testEnv(root, envOverrides),
  });
}

function backupWithContent(directory: string, prefix: string, expected: string): void {
  const backup = readdirSync(directory).find((name) => name.startsWith(prefix));
  assert.ok(backup, `missing backup ${prefix}`);
  assert.equal(readFileSync(join(directory, backup), 'utf8'), expected);
}

test('installs all adapters, renders instruction files, and preserves legacy user data', {
  timeout: 60_000,
}, () => {
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const project = join(root, 'project');
  const codex = join(root, 'codex-home');
  const claude = join(root, 'claude-home');
  const cursor = join(project, '.cursor');
  mkdirSync(project, { recursive: true });
  const gitInit = spawnSync('git', ['-C', project, 'init', '-q'], { encoding: 'utf8' });
  assert.equal(gitInit.status, 0, gitInit.stderr);
  mkdirSync(join(cursor, 'rules'), { recursive: true });
  mkdirSync(codex, { recursive: true });
  mkdirSync(claude, { recursive: true });
  const legacyHub = join(root, '.agents', 'harnessmith');
  mkdirSync(join(legacyHub, 'skills', 'krx-harness'), { recursive: true });
  mkdirSync(join(legacyHub, 'state'), { recursive: true });
  writeFileSync(join(legacyHub, 'skills', 'krx-harness', 'marker.txt'), 'old harness');
  writeFileSync(join(legacyHub, 'state', 'keep.txt'), 'preserved state');
  writeFileSync(join(codex, 'AGENTS.md'), 'old codex');
  writeFileSync(join(claude, 'AGENTS.md'), 'old claude canonical');
  writeFileSync(join(claude, 'CLAUDE.md'), 'old claude');
  writeFileSync(join(cursor, 'AGENTS.md'), 'old cursor canonical');
  writeFileSync(join(cursor, 'rules', 'krx-harness.mdc'), 'old cursor');

  const output = execute(root, [
    '--agent',
    'all,claude-code,cursor',
    '--project',
    project,
    '--yes',
    '--force',
  ]);
  assert.match(output, /Installed codex/);
  assert.match(output, /Installed cursor/);
  assert.match(output, /Installed claude-code/);

  const codexRules = readFileSync(join(codex, 'AGENTS.md'), 'utf8');
  const claudeRules = readFileSync(join(claude, 'CLAUDE.md'), 'utf8');
  const cursorRules = readFileSync(join(cursor, 'rules', 'krx-harness.mdc'), 'utf8');
  assert.doesNotMatch(codexRules, /\{\{HARNESS_[A-Z_]+\}\}/);
  assert.ok(codexRules.includes('memory profile-list --json'));
  assert.ok(!codexRules.includes(join(root, 'agent-docs', 'profile.md')));
  assert.match(codexRules, /`krx`/);
  for (const instruction of [
    join(codex, 'AGENTS.md'),
    join(claude, 'AGENTS.md'),
    join(claude, 'CLAUDE.md'),
    join(cursor, 'AGENTS.md'),
    join(cursor, 'rules', 'krx-harness.mdc'),
  ]) {
    assert.equal(lstatSync(instruction).isSymbolicLink(), false, instruction);
  }
  assert.match(claudeRules, /宿主原生 memory 只是待核对线索/);
  assert.match(cursorRules, /^---\ndescription: Personal coding agent harness/m);
  assert.match(cursorRules, /alwaysApply: true/);
  assert.match(cursorRules, /managed-by: kyrbis/);
  assert.ok(existsSync(join(codex, '.kyrbis', 'install.json')));
  // Schema 2 global Memory is a managed SQLite layout; no README/core/profile.md
  // fact source is generated (the profile lives in profile_entries).
  assert.ok(existsSync(join(root, 'agent-docs', 'metadata.sqlite')));
  assert.ok(existsSync(join(root, 'agent-docs', 'content')));
  assert.equal(existsSync(join(root, 'agent-docs', 'profile.md')), false);
  assert.equal(existsSync(join(root, 'agent-docs', 'core.md')), false);
  assert.ok(existsSync(join(root, 'personal-harness', 'AGENTS.md')));
  assert.equal(existsSync(join(root, '.kyrbis', 'dist')), false);
  assert.equal(existsSync(join(root, '.kyrbis', 'scripts')), false);
  assert.equal(existsSync(join(root, '.kyrbis', '.kyrbis', 'install.json')), false);

  const projectStatus = spawnSync('git', ['-C', project, 'status', '--short'], {
    encoding: 'utf8',
  });
  assert.equal(projectStatus.status, 0, projectStatus.stderr);
  assert.equal(projectStatus.stdout, '');

  backupWithContent(codex, 'AGENTS.md.backup-', 'old codex');
  backupWithContent(claude, 'AGENTS.md.backup-', 'old claude canonical');
  backupWithContent(claude, 'CLAUDE.md.backup-', 'old claude');
  backupWithContent(cursor, 'AGENTS.md.backup-', 'old cursor canonical');
  backupWithContent(join(cursor, 'rules'), 'krx-harness.mdc.backup-', 'old cursor');
  assert.equal(
    readFileSync(join(legacyHub, 'skills', 'krx-harness', 'marker.txt'), 'utf8'),
    'old harness',
  );
  assert.equal(readFileSync(join(legacyHub, 'state', 'keep.txt'), 'utf8'), 'preserved state');
  assert.equal(existsSync(join(legacyHub, 'entry')), false);
  assert.equal(existsSync(join(legacyHub, '.kyrbis')), false);

  for (const skill of [
    join(root, '.agents', 'skills', 'krx-harness'),
    join(claude, 'skills', 'krx-harness'),
    join(project, '.agents', 'skills', 'krx-harness'),
  ]) {
    assert.ok(existsSync(join(skill, 'SKILL.md')), skill);
    assert.ok(existsSync(join(skill, 'docs', 'README.md')), skill);
    assert.equal(existsSync(join(skill, 'packages')), false);
    assert.equal(existsSync(join(skill, 'dist')), false);
    assert.equal(existsSync(join(skill, 'scripts')), false);
    assert.equal(existsSync(join(skill, 'install-context.json')), false);
    assert.doesNotMatch(readFileSync(join(skill, 'SKILL.md'), 'utf8'), /\{\{HARNESS_/);
  }

  const version = JSON.parse(executeRuntime(root, ['version', '--json']));
  assert.equal(version.harnessVersion, '3.0.0');
  assert.match(executeRuntime(root, ['doctor']), /Doctor passed/);
  const validation = JSON.parse(executeRuntime(root, ['validate', '--json']));
  assert.equal(validation.valid, true);

  const status = execute(root, ['status', '--agent', 'all', '--project', project]);
  assert.match(status, /"status":"managed"/);
});

test('refuses unmanaged files without force and restores them on uninstall', () => {
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-conflict-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const codex = join(root, 'codex-home');
  mkdirSync(codex, { recursive: true });
  writeFileSync(join(codex, 'AGENTS.md'), 'personal rules');

  const refused = executeResult(root, ['--agent', 'codex']);
  assert.equal(refused.status, 3);
  assert.match(refused.stderr, /require --force/);
  assert.equal(readFileSync(join(codex, 'AGENTS.md'), 'utf8'), 'personal rules');

  execute(root, ['--agent', 'codex', '--force']);
  assert.match(readFileSync(join(codex, 'AGENTS.md'), 'utf8'), /managed-by: kyrbis/);
  const uninstalled = execute(root, ['uninstall', '--agent', 'codex']);
  assert.match(uninstalled, /Uninstalled codex/);
  assert.equal(readFileSync(join(codex, 'AGENTS.md'), 'utf8'), 'personal rules');
  assert.equal(existsSync(join(root, '.agents', 'skills', 'krx-harness')), false);
  assert.equal(existsSync(join(codex, '.kyrbis', 'install.json')), false);
  assert.equal(existsSync(join(root, '.agents', 'harnessmith')), false);
  assert.equal(existsSync(join(root, '.kyrbis', 'skills')), false);
});

test('requires force when a managed file was modified and restore returns the previous layer', () => {
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-restore-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  execute(root, ['--agent', 'codex']);
  const rules = join(root, 'codex-home', 'AGENTS.md');
  const first = readFileSync(rules, 'utf8');
  writeFileSync(rules, `${first}\nuser edit\n`);

  const refused = executeResult(root, ['--agent', 'codex']);
  assert.equal(refused.status, 3);
  assert.match(refused.stderr, /require --force/);
  execute(root, ['--agent', 'codex', '--force']);
  execute(root, ['restore', '--agent', 'codex']);
  assert.match(readFileSync(rules, 'utf8'), /user edit/);
});

test('json restore refusal uses the stable safety error contract', () => {
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-restore-json-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  execute(root, ['--agent', 'codex']);
  const rules = join(root, 'codex-home', 'AGENTS.md');
  writeFileSync(rules, `${readFileSync(rules, 'utf8')}\nuser edit\n`);

  const result = executeResult(root, ['restore', '--agent', 'codex', '--json']);

  assert.equal(result.status, 3);
  const report = JSON.parse(result.stderr);
  assert.equal(report.error.code, 'SAFETY_CONFLICT');
  assert.equal(report.error.exitCode, 3);
  assert.match(report.error.message, /modified/);
});

test('rejects a tampered installation record before recovery touches paths', () => {
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-record-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  execute(root, ['--agent', 'codex']);
  const recordPath = join(root, 'codex-home', '.kyrbis', 'install.json');
  const victim = join(root, 'victim.txt');
  writeFileSync(victim, 'keep me');
  const record = JSON.parse(readFileSync(recordPath, 'utf8'));
  record.outputs[0].path = victim;
  writeFileSync(recordPath, `${JSON.stringify(record, null, 2)}\n`);

  const result = executeResult(root, ['uninstall', '--agent', 'codex', '--force']);
  assert.equal(result.status, 3);
  assert.match(result.stderr, /do not match the contract/);
  assert.equal(readFileSync(victim, 'utf8'), 'keep me');
});

test('dry-run reports destinations without creating agent homes', () => {
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-dry-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'project'));
  const output = execute(root, ['--agent', 'all', '--project', join(root, 'project'), '--dry-run']);
  for (const adapter of defaultAgentNames) {
    assert.match(output, new RegExp(`"adapter":"${adapter}"`));
  }
  assert.doesNotMatch(output, /"adapter":"claude-code"/);
  assert.doesNotMatch(output, /"adapter":"cursor"/);
  assert.match(output, /"action":"create"/);
  assert.equal(existsSync(join(root, 'codex-home')), false);
  assert.equal(existsSync(join(root, 'claude-home')), false);
  assert.equal(existsSync(join(root, 'opencode-home')), false);
  assert.equal(existsSync(join(root, 'project', '.cursor')), false);
});

test('json mode emits parseable automation output without terminal decoration', () => {
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-json-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'project'));
  const preview = execute(root, [
    'install',
    '--agent',
    'all',
    '--project',
    join(root, 'project'),
    '--dry-run',
    '--json',
  ]);
  const plans = preview
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  assert.deepEqual(
    plans.map(({ adapter }) => adapter),
    [...defaultAgentNames],
  );
  assert.equal(plans[0].capabilities.scope, 'global');
  assert.ok(plans.every((plan) => plan.capabilities.scope === 'global'));
  assert.equal(plans[0].capabilities.enforcement.instructions, 'advisory');
  assert.equal(plans[0].capabilities.enforcement.permissions, 'host-owned');
  assert.doesNotMatch(preview, /[◆●│]/);

  const installed = execute(root, ['install', '--agent', 'codex', '--no-init-global', '--json']);
  const result = JSON.parse(installed);
  assert.equal(result.command, 'install');
  assert.equal(result.results[0].adapter, 'codex');
  assert.equal(result.results[0].initializeGlobalMemory, false);
});

test('json mode emits a structured safety error and a distinct exit code', () => {
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-json-error-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const codex = join(root, 'codex-home');
  mkdirSync(codex, { recursive: true });
  writeFileSync(join(codex, 'AGENTS.md'), 'unmanaged rules');

  const result = executeResult(root, ['install', '--agent', 'codex', '--json']);

  assert.equal(result.status, 3);
  assert.equal(result.stdout, '');
  const report = JSON.parse(result.stderr);
  assert.equal(report.version, 1);
  assert.equal(report.ok, false);
  assert.equal(report.error.code, 'SAFETY_CONFLICT');
  assert.equal(report.error.exitCode, 3);
  assert.match(report.error.message, /require --force/);
});

test('json mode converts Commander usage failures into one structured error', () => {
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-json-usage-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));

  const result = executeResult(root, ['install', '--agent', 'codex', '--unknown', '--json']);

  assert.equal(result.status, 2);
  assert.equal(result.stdout, '');
  const lines = result.stderr.trim().split('\n');
  assert.equal(lines.length, 1);
  const report = JSON.parse(elementAt(lines, 0));
  assert.equal(report.error.code, 'CLI_USAGE');
  assert.equal(report.error.exitCode, 2);
});

test('json mode never prompts when the target agent is missing', () => {
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-json-agent-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));

  const result = executeResult(root, ['install', '--dry-run', '--json']);

  assert.equal(result.status, 2);
  assert.equal(result.stdout, '');
  const report = JSON.parse(result.stderr);
  assert.equal(report.error.code, 'CLI_USAGE');
  assert.match(report.error.message, /agent/i);
});

test('no-init-global installs files without creating shared memory', () => {
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-no-init-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  execute(root, ['--agent', 'codex', '--no-init-global']);
  const skill = join(root, '.agents', 'skills', 'krx-harness');
  assert.ok(existsSync(join(skill, 'SKILL.md')));
  assert.equal(existsSync(join(skill, 'scripts')), false);
  assert.equal(existsSync(join(skill, 'dist')), false);
  assert.equal(existsSync(join(root, '.agents', 'harnessmith')), false);
  assert.equal(existsSync(join(root, 'agent-docs')), false);
  assert.ok(existsSync(join(root, 'personal-harness', 'AGENTS.md')));
});

test('global-memory initialization failure rolls back installed files', () => {
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-init-failure-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const codex = join(root, 'codex-home');
  mkdirSync(codex, { recursive: true });
  writeFileSync(join(codex, 'AGENTS.md'), 'original rules');
  writeFileSync(join(root, 'agent-docs'), 'path blocker');

  const result = executeResult(root, ['--agent', 'codex', '--force']);
  assert.equal(result.status, 1);
  assert.equal(readFileSync(join(codex, 'AGENTS.md'), 'utf8'), 'original rules');
  assert.equal(existsSync(join(root, '.agents', 'harnessmith')), false);
  assert.equal(existsSync(join(root, '.kyrbis', 'skills')), false);
  assert.equal(existsSync(join(root, '.agents', 'skills', 'krx-harness')), false);
  assert.equal(readFileSync(join(root, 'agent-docs'), 'utf8'), 'path blocker');
});

test('mutable Harness state stays managed across status and upgrade', () => {
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-state-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  execute(root, ['--agent', 'codex']);
  const state = join(root, '.kyrbis', 'state');
  mkdirSync(state, { recursive: true });
  writeFileSync(join(state, 'runtime.json'), '{"checkpoint":1}\n');

  const status = execute(root, ['status', '--agent', 'codex']);
  assert.match(status, /"status":"managed"/);
  execute(root, ['--agent', 'codex']);
  assert.equal(readFileSync(join(state, 'runtime.json'), 'utf8'), '{"checkpoint":1}\n');
});

test('multi-Agent uninstall preflights every target before changing any target', () => {
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-lifecycle-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  execute(root, ['--agent', 'codex,claude-code']);
  const codexRules = join(root, 'codex-home', 'AGENTS.md');
  const claudeRules = join(root, 'claude-home', 'CLAUDE.md');
  writeFileSync(claudeRules, `${readFileSync(claudeRules, 'utf8')}\nuser edit\n`);

  const result = executeResult(root, ['uninstall', '--agent', 'codex,claude-code']);
  assert.equal(result.status, 3);
  assert.match(result.stderr, /modified/);
  assert.ok(existsSync(codexRules));
  assert.ok(existsSync(join(root, 'codex-home', '.kyrbis', 'install.json')));
  assert.ok(existsSync(join(root, 'claude-home', '.kyrbis', 'install.json')));
});

test('overlapping Agent homes are rejected before creating files', () => {
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-overlap-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const shared = join(root, 'shared-home');
  const result = executeResult(root, ['--agent', 'codex,claude-code', '--dry-run'], {
    CODEX_HOME: shared,
    CLAUDE_CONFIG_DIR: shared,
  });
  assert.equal(result.status, 3);
  assert.match(result.stderr, /destinations overlap/);
  assert.equal(existsSync(shared), false);
});

test('rejects a symlinked Cursor rules directory before writing outside the project', () => {
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-symlink-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const project = join(root, 'project');
  const cursor = join(project, '.cursor');
  const outside = join(root, 'outside');
  mkdirSync(cursor, { recursive: true });
  mkdirSync(outside, { recursive: true });
  const gitInit = spawnSync('git', ['-C', project, 'init', '-q'], { encoding: 'utf8' });
  assert.equal(gitInit.status, 0, gitInit.stderr);
  symlinkSync(outside, join(cursor, 'rules'), 'dir');

  const result = executeResult(root, [
    'install',
    '--agent',
    'cursor',
    '--project',
    project,
    '--no-init-global',
  ]);

  assert.equal(result.status, 3);
  assert.match(result.stderr, /symlink|symbolic link/i);
  assert.equal(existsSync(join(outside, 'krx-harness.mdc')), false);
  assert.equal(existsSync(join(cursor, 'skills', 'krx-harness')), false);
  assert.equal(existsSync(join(cursor, '.kyrbis', 'install.json')), false);
});

test('uninstall preserves customized personal overlay', () => {
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-personal-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  execute(root, ['--agent', 'codex']);
  const personalRules = join(root, 'personal-harness', 'AGENTS.md');
  writeFileSync(personalRules, `${readFileSync(personalRules, 'utf8')}\ncustom rule\n`);
  execute(root, ['uninstall', '--agent', 'codex']);
  assert.match(readFileSync(personalRules, 'utf8'), /custom rule/);
});

test('refuses to replace a non-regular managed target even with --force', () => {
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-non-regular-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const codexHome = join(root, 'codex-home');
  // A directory where the always-on instruction file belongs.
  mkdirSync(join(codexHome, 'AGENTS.md'), { recursive: true });

  const result = spawnSync(
    process.execPath,
    [cli, 'install', '--agent', 'codex', '--force', '--yes'],
    { cwd: root, encoding: 'utf8', env: testEnv(root) },
  );

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /non-regular/i);
  // The unmanaged entry is untouched and no backup of it exists.
  assert.equal(lstatSync(join(codexHome, 'AGENTS.md')).isDirectory(), true);
  assert.equal(
    readdirSync(codexHome).some((entry) => entry.startsWith('AGENTS.md.backup-')),
    false,
  );
});
