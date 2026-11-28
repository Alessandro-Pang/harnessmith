import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { onTestFinished, test } from 'vitest';

const packageRoot = dirname(dirname(dirname(dirname(dirname(fileURLToPath(import.meta.url))))));
const outerBin = join(packageRoot, 'bin', 'harnessmith.mjs');
const runtimeBin = join(packageRoot, 'bin', 'harness.mjs');

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'harnessmith-runtime-bin-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: root,
    CODEX_HOME: join(root, 'codex-home'),
    HARNESS_MEMORY_HOME: join(root, 'agent-docs'),
    HARNESS_PERSONAL_HOME: join(root, 'personal-harness'),
    HARNESS_REPOSITORY_ROOT: root,
    HARNESS_OWNER: 'runtime-bin-test',
  };
  delete env.HARNESS_HOME;
  return { root, env };
}

function run(bin: string, root: string, env: NodeJS.ProcessEnv, args: string[]) {
  return spawnSync(process.execPath, [bin, ...args], { cwd: root, env, encoding: 'utf8' });
}

test('Runtime bin executes its bundled Runtime without an installation or managed hub', () => {
  const { root, env } = fixture();

  const result = run(runtimeBin, root, env, ['version', '--json']);

  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.equal(result.stderr, '');
  const report = JSON.parse(result.stdout);
  assert.equal(report.harnessVersion, '3.0.0');
  assert.equal(report.schemaVersion, 3);
  assert.equal(existsSync(join(root, '.agents', 'harnessmith')), false);
});

test('Runtime help names the harness executable', () => {
  const { root, env } = fixture();

  const result = run(runtimeBin, root, env, ['health', '--help']);

  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout, /Usage: harness health/);
});

test('Runtime bin maps Commander failures to CLI_USAGE in text and JSON modes', () => {
  const { root, env } = fixture();

  const text = run(runtimeBin, root, env, ['not-a-command']);
  const json = run(runtimeBin, root, env, ['not-a-command', '--json']);

  assert.equal(text.status, 2, `${text.stdout}\n${text.stderr}`);
  assert.match(text.stderr, /unknown command/i);
  assert.equal(json.status, 2, `${json.stdout}\n${json.stderr}`);
  assert.equal(json.stdout, '');
  const report = JSON.parse(json.stderr);
  assert.equal(report.error.code, 'CLI_USAGE');
  assert.equal(report.error.exitCode, 2);
});

test('outer CLI rejects Runtime commands and omits the Runtime help block', () => {
  const { root, env } = fixture();

  const version = run(outerBin, root, env, ['version', '--json']);
  const help = run(outerBin, root, env, ['--help']);

  assert.equal(version.status, 2, `${version.stdout}\n${version.stderr}`);
  assert.equal(version.stdout, '');
  assert.equal(JSON.parse(version.stderr).error.code, 'CLI_USAGE');
  assert.equal(help.status, 0, `${help.stdout}\n${help.stderr}`);
  assert.doesNotMatch(help.stdout, /Runtime commands \(executed by the bundled Runtime\)/);
});

test('Runtime bin preserves SafePathError classification across the bundle boundary', () => {
  const { root, env } = fixture();
  const project = join(root, 'project');
  mkdirSync(project, { recursive: true });
  const git = spawnSync('git', ['-C', project, 'init', '-q'], { encoding: 'utf8' });
  assert.equal(git.status, 0, git.stderr);
  const initialized = run(runtimeBin, root, env, ['init', 'project', project]);
  assert.equal(initialized.status, 0, `${initialized.stdout}\n${initialized.stderr}`);
  const outside = join(root, 'outside');
  const linked = join(root, 'linked');
  mkdirSync(outside, { recursive: true });
  symlinkSync(outside, linked, 'dir');
  const output = join(linked, 'bundle');

  const text = run(runtimeBin, root, env, ['backup', 'export', project, '--output', output]);
  const json = run(runtimeBin, root, env, [
    'backup',
    'export',
    project,
    '--output',
    output,
    '--json',
  ]);

  assert.equal(text.status, 3, `${text.stdout}\n${text.stderr}`);
  assert.match(text.stderr, /Unsafe path contains a symbolic link/);
  assert.equal(json.status, 3, `${json.stdout}\n${json.stderr}`);
  assert.equal(json.stdout, '');
  const report = JSON.parse(json.stderr);
  assert.equal(report.error.code, 'UNSAFE_PATH');
  assert.equal(report.error.exitCode, 3);
});

test('Runtime bin reports a missing bundle in text and JSON modes', () => {
  const { root, env } = fixture();
  const isolated = join(root, 'isolated-package');
  mkdirSync(isolated, { recursive: true });
  cpSync(join(packageRoot, 'bin'), join(isolated, 'bin'), { recursive: true });
  cpSync(join(packageRoot, 'dist'), join(isolated, 'dist'), {
    recursive: true,
    filter: (path) => path !== join(packageRoot, 'dist', 'harness.mjs'),
  });
  const isolatedBin = join(isolated, 'bin', 'harness.mjs');

  const text = run(isolatedBin, root, env, ['version']);
  const json = run(isolatedBin, root, env, ['version', '--json']);

  assert.equal(text.status, 1, `${text.stdout}\n${text.stderr}`);
  assert.match(text.stderr, /^ERROR /);
  assert.equal(json.status, 1, `${json.stdout}\n${json.stderr}`);
  assert.equal(json.stdout, '');
  const report = JSON.parse(json.stderr);
  assert.equal(report.error.code, 'INTERNAL_ERROR');
  assert.equal(report.error.exitCode, 1);
});
