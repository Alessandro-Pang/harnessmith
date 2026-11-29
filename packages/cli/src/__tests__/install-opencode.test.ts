import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { onTestFinished, test } from 'vitest';

const packageRoot = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const cli = join(packageRoot, '..', '..', 'bin', 'kyrbis.mjs');

function execute(root: string, args: string[]) {
  return spawnSync(process.execPath, [cli, ...args], {
    cwd: root,
    encoding: 'utf8',
    env: {
      ...process.env,
      HOME: root,
      OPENCODE_CONFIG_DIR: join(root, 'opencode-home'),
      XDG_CONFIG_HOME: join(root, 'xdg-config'),
      HARNESS_MEMORY_HOME: join(root, 'agent-docs'),
      HARNESS_PERSONAL_HOME: join(root, 'personal-harness'),
      HARNESS_REPOSITORY_ROOT: join(root, 'repos'),
      HARNESS_OWNER: 'opencode-test',
    },
  });
}

test('OpenCode install, status, and uninstall use the fixed ~/.config/opencode root', () => {
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-opencode-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const agentHome = join(realpathSync.native(root), '.config', 'opencode');
  const rules = join(agentHome, 'AGENTS.md');
  mkdirSync(agentHome, { recursive: true });
  writeFileSync(rules, 'existing opencode rules');

  const installed = execute(root, ['install', '--agent', 'opencode', '--force', '--json']);
  assert.equal(installed.status, 0, installed.stderr);
  const installResult = JSON.parse(installed.stdout);
  assert.equal(installResult.results[0].adapter, 'opencode');
  assert.equal(installResult.results[0].home, agentHome);
  assert.match(readFileSync(rules, 'utf8'), /managed-by: kyrbis/);
  const backup = readdirSync(agentHome).find((name) => name.startsWith('AGENTS.md.backup-'));
  assert.ok(backup);
  assert.equal(readFileSync(join(agentHome, backup), 'utf8'), 'existing opencode rules');

  const status = execute(root, ['status', '--agent', 'opencode', '--json']);
  assert.equal(status.status, 0, status.stderr);
  assert.equal(JSON.parse(status.stdout).outputs[0].status, 'managed');

  const uninstalled = execute(root, ['uninstall', '--agent', 'opencode', '--json']);
  assert.equal(uninstalled.status, 0, uninstalled.stderr);
  assert.equal(readFileSync(rules, 'utf8'), 'existing opencode rules');
  assert.equal(existsSync(join(agentHome, 'skills', 'krx-harness')), false);
  assert.equal(existsSync(join(agentHome, '.kyrbis', 'install.json')), false);
});

test('OPENCODE_CONFIG_DIR and XDG_CONFIG_DIR never receive the always-on instruction', () => {
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-opencode-negative-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const canonicalRoot = realpathSync.native(root);
  const configured = join(root, 'opencode-home');
  mkdirSync(configured, { recursive: true });
  writeFileSync(join(configured, 'AGENTS.md'), 'custom dir rules');

  const installed = execute(root, ['install', '--agent', 'opencode', '--no-init-global', '--json']);
  assert.equal(installed.status, 0, installed.stderr);
  assert.equal(
    JSON.parse(installed.stdout).results[0].home,
    join(canonicalRoot, '.config', 'opencode'),
  );
  assert.match(
    readFileSync(join(canonicalRoot, '.config', 'opencode', 'AGENTS.md'), 'utf8'),
    /managed-by: kyrbis/,
  );
  // The custom config dir and the XDG root stay untouched by the instruction transaction.
  assert.equal(readFileSync(join(configured, 'AGENTS.md'), 'utf8'), 'custom dir rules');
  assert.equal(existsSync(join(configured, '.kyrbis')), false);
  assert.equal(existsSync(join(root, 'xdg-config', 'opencode', 'AGENTS.md')), false);

  const uninstalled = execute(root, ['uninstall', '--agent', 'opencode', '--json']);
  assert.equal(uninstalled.status, 0, uninstalled.stderr);
  assert.equal(existsSync(join(canonicalRoot, '.config', 'opencode', 'AGENTS.md')), false);
  assert.equal(readFileSync(join(configured, 'AGENTS.md'), 'utf8'), 'custom dir rules');
});
