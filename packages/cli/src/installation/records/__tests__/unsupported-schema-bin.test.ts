import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { onTestFinished, test } from 'vitest';

const packageRoot = fileURLToPath(new URL('../../../../../..', import.meta.url));
const kyrbisBin = join(packageRoot, 'bin', 'kyrbis.mjs');
const krxBin = join(packageRoot, 'bin', 'krx.mjs');

function fixture(prefix: string) {
  const root = mkdtempSync(join(tmpdir(), prefix));
  onTestFinished(() => rmSync(root, { force: true, recursive: true }));
  const env = {
    ...process.env,
    HOME: root,
    CODEX_HOME: join(root, 'codex-home'),
    HARNESS_MEMORY_HOME: join(root, 'global-memory'),
    HARNESS_PERSONAL_HOME: join(root, 'personal'),
    HARNESS_REPOSITORY_ROOT: root,
    HARNESS_OWNER: 'unsupported-schema-test',
  };
  return { root, env };
}

function runBin(bin: string, env: NodeJS.ProcessEnv, args: string[], cwd: string) {
  return spawnSync(process.execPath, [bin, ...args], { cwd, env, encoding: 'utf8' });
}

const fiveFields = ['artifact', 'foundVersion', 'expectedVersion', 'reasonCode', 'nextAction'];

test('real kyrbis bin emits the full five-field unsupported-schema payload for an old install record', () => {
  const { root, env } = fixture('kyrbis-unsupported-record-');
  const codexHome = env.CODEX_HOME as string;
  mkdirSync(join(codexHome, '.kyrbis'), { recursive: true });
  // A legacy schema-3 install record must fail closed without migration or field loss.
  writeFileSync(
    join(codexHome, '.kyrbis', 'install.json'),
    `${JSON.stringify({ schemaVersion: 3, adapter: 'codex', outputs: [] })}\n`,
  );
  const result = runBin(kyrbisBin, env, ['restore', '--agent', 'codex', '--yes', '--json'], root);
  assert.notEqual(result.status, 0, result.stdout);
  const report = JSON.parse(result.stderr);
  assert.equal(report.ok, false);
  assert.ok(report.unsupportedSchema, `expected unsupportedSchema payload: ${result.stderr}`);
  assert.deepEqual(Object.keys(report.unsupportedSchema).sort(), [...fiveFields].sort());
  assert.equal(report.unsupportedSchema.artifact, 'install-record');
  assert.equal(report.unsupportedSchema.foundVersion, 3);
  assert.equal(report.unsupportedSchema.expectedVersion, 4);
  assert.equal(report.unsupportedSchema.reasonCode, 'unsupported-schema');
  assert.equal(typeof report.unsupportedSchema.nextAction, 'string');
  assert.ok(report.unsupportedSchema.nextAction.length > 0);
});

test('real krx bin emits the full five-field unsupported-schema payload for a legacy memory root', () => {
  const { root, env } = fixture('krx-unsupported-memory-');
  const globalMemory = env.HARNESS_MEMORY_HOME as string;
  mkdirSync(globalMemory, { recursive: true });
  // A legacy Markdown profile marks the root as a pre-schema-2 layout.
  writeFileSync(join(globalMemory, 'profile.md'), '# legacy profile\n');
  const result = runBin(krxBin, env, ['memory', 'list', 'global', '--json'], root);
  assert.notEqual(result.status, 0, result.stdout);
  const report = JSON.parse(result.stderr);
  assert.equal(report.ok, false);
  assert.ok(report.unsupportedSchema, `expected unsupportedSchema payload: ${result.stderr}`);
  assert.deepEqual(Object.keys(report.unsupportedSchema).sort(), [...fiveFields].sort());
  assert.equal(report.unsupportedSchema.artifact, 'Memory root layout');
  assert.equal(report.unsupportedSchema.foundVersion, 'legacy-markdown');
  assert.equal(report.unsupportedSchema.expectedVersion, 2);
  assert.equal(report.unsupportedSchema.reasonCode, 'unsupported-schema');
});
